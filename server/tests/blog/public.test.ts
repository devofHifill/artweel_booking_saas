import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { resetDb } from '../helpers/fixtures';
import { resetRateLimits } from '../../src/middleware/rate-limit';
import { config } from '../../src/config';

const SITE = config.PUBLIC_URL.replace(/\/$/, '');

/**
 * The public blog through the real app: routing, 404s, redirects, SEO tags,
 * the feed and the sitemap. Dates are relative to the real clock, because the
 * router reads it.
 */

const app = createApp();
const DAY = 24 * 3600 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

beforeAll(async () => {
  await prisma.$connect();
});
afterAll(async () => {
  await prisma.$disconnect();
});

async function seed() {
  const author = await prisma.blogAuthor.create({
    data: { slug: 'maya', name: 'Maya Ortiz', role: 'Writer', location: 'Kolkata, West Bengal', bio: 'Writes things.' },
  });
  const pricing = await prisma.blogCategory.create({
    data: { slug: 'pricing', name: 'Pricing', description: 'About prices.' },
  });
  const tag = await prisma.blogTag.create({ data: { slug: 'kiln', name: 'Kiln' } });

  const main = await prisma.blogPost.create({
    data: {
      slug: 'price-a-class',
      title: 'How to price a class',
      excerpt: 'Start from the seat.',
      metaDescription: 'A method for pricing classes from your own costs.',
      status: 'PUBLISHED',
      publishedAt: ago(5),
      authorId: author.id,
      categoryId: pricing.id,
      // Stored unsafe on purpose: render must sanitise again.
      contentHtml:
        '<h2>Seats</h2><p>One</p><h2>Costs</h2><p>Two</p><h2>Mistakes</h2><p>Three<script>alert(1)</script></p><div data-cta="start-trial"></div>',
      faqs: [{ q: 'Is it hard?', a: 'No.' }],
      tags: { create: [{ tagId: tag.id }] },
    },
  });
  await prisma.blogRedirect.create({ data: { fromSlug: 'old-pricing', postId: main.id } });

  await prisma.blogPost.create({
    data: { slug: 'second', title: 'Second post', status: 'PUBLISHED', publishedAt: ago(1), categoryId: pricing.id, contentHtml: '<p>x</p>' },
  });
  await prisma.blogPost.create({
    data: { slug: 'future', title: 'Future post', status: 'PUBLISHED', publishedAt: new Date(Date.now() + 3 * DAY), contentHtml: '<p>x</p>' },
  });
  await prisma.blogPost.create({
    data: { slug: 'drafty', title: 'Draft post', status: 'DRAFT', contentHtml: '<p>x</p>' },
  });
  await prisma.blogPost.create({
    data: { slug: 'quiet', title: 'Quiet post', status: 'PUBLISHED', publishedAt: ago(2), noindex: true, contentHtml: '<p>x</p>' },
  });
}

beforeEach(async () => {
  await resetDb();
  resetRateLimits();
  await seed();
});

describe('blog index', () => {
  it('lists public posts only, inside the site shell', async () => {
    const res = await request(app).get('/blog');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/html/);
    expect(res.text).toContain('How to price a class');
    expect(res.text).toContain('Second post');
    expect(res.text).not.toContain('Future post');
    expect(res.text).not.toContain('Draft post');
    expect(res.text).toContain('class="site-header"');
    expect(res.text).toContain(`<link rel="canonical" href="${SITE}/blog">`);
    expect(res.text).toContain('"@type":"Blog"');
    expect(res.text.match(/<h1[\s>]/g)).toHaveLength(1);
  });

  it('has one URL per page', async () => {
    expect((await request(app).get('/blog/')).headers.location).toBe('/blog');
    expect((await request(app).get('/blog?page=1')).headers.location).toBe('/blog');
    expect((await request(app).get('/blog?page=2')).status).toBe(404);
    expect((await request(app).get('/blog?page=abc')).status).toBe(404);
  });
});

describe('blog post', () => {
  it('renders with SEO tags, contents, FAQ, CTA and structured data', async () => {
    const res = await request(app).get('/blog/price-a-class');
    expect(res.status).toBe(200);
    expect(res.text).toContain('<title>How to price a class | BookAIHub</title>');
    expect(res.text).toContain('content="A method for pricing classes from your own costs."');
    expect(res.text).toContain(`<link rel="canonical" href="${SITE}/blog/price-a-class">`);
    expect(res.text).toContain('<meta name="robots" content="index, follow, max-image-preview:large">');
    expect(res.text).toContain('<meta property="og:type" content="article">');
    expect(res.text).toContain('"@type":"BlogPosting"');
    expect(res.text).toContain('"@type":"BreadcrumbList"');
    expect(res.text).toContain('"@type":"FAQPage"');
    expect(res.text).toContain('<nav class="blog-toc"');
    expect(res.text).toContain('<h2 id="costs">Costs</h2>');
    expect(res.text).toContain('blog-cta-inline');
    expect(res.text).toContain('/blog/author/maya');
    expect(res.text).not.toContain('alert(1)');
    expect(res.text.match(/<h1[\s>]/g)).toHaveLength(1);
  });

  it('hides drafts and scheduled posts behind the normal 404', async () => {
    for (const slug of ['drafty', 'future', 'does-not-exist']) {
      const res = await request(app).get(`/blog/${slug}`).set('Accept', 'text/html');
      expect(res.status).toBe(404);
      expect(res.text).not.toContain('Draft post');
    }
  });

  it('a noindex post is reachable but tells crawlers not to index it', async () => {
    const res = await request(app).get('/blog/quiet');
    expect(res.status).toBe(200);
    expect(res.text).toContain('<meta name="robots" content="noindex, follow">');
  });

  it('falls back to the search title and description for the share card', async () => {
    const res = await request(app).get('/blog/price-a-class');
    // Nothing social was set on this post, so the card reuses what search sees
    // rather than leaving an empty og:title behind.
    expect(res.text).toContain('<meta property="og:title" content="How to price a class | BookAIHub">');
    expect(res.text).toContain('<meta property="og:description" content="A method for pricing classes from your own costs.">');
    expect(res.text).toContain('<meta name="twitter:title" content="How to price a class | BookAIHub">');
  });

  it('a share title and description override the card without touching search', async () => {
    await prisma.blogPost.create({
      data: {
        slug: 'shared',
        title: 'Shared post',
        metaDescription: 'What a searcher reads.',
        socialTitle: 'Something punchier for social',
        socialDescription: 'What a scroller reads.',
        status: 'PUBLISHED',
        publishedAt: ago(1),
        contentHtml: '<p>x</p>',
      },
    });
    const res = await request(app).get('/blog/shared');
    expect(res.status).toBe(200);

    expect(res.text).toContain('<meta property="og:title" content="Something punchier for social">');
    expect(res.text).toContain('<meta property="og:description" content="What a scroller reads.">');
    expect(res.text).toContain('<meta name="twitter:title" content="Something punchier for social">');
    expect(res.text).toContain('<meta name="twitter:description" content="What a scroller reads.">');

    // Search still gets the search words; the override is for the card only.
    expect(res.text).toContain('<title>Shared post | BookAIHub</title>');
    expect(res.text).toContain('<meta name="description" content="What a searcher reads.">');
  });

  it('nofollow is independent of noindex', async () => {
    await prisma.blogPost.create({
      data: {
        slug: 'linky',
        title: 'Linky post',
        status: 'PUBLISHED',
        publishedAt: ago(1),
        nofollow: true,
        contentHtml: '<p>x</p>',
      },
    });
    const res = await request(app).get('/blog/linky');
    expect(res.status).toBe(200);
    // Indexable, but its links are not to be followed.
    expect(res.text).toContain('<meta name="robots" content="index, nofollow, max-image-preview:large">');
  });

  it('never publishes the focus keyword', async () => {
    await prisma.blogPost.update({
      where: { slug: 'price-a-class' },
      data: { focusKeyword: 'kiln shelf secret' },
    });
    const res = await request(app).get('/blog/price-a-class');
    expect(res.text).not.toContain('kiln shelf secret');
    expect(res.text).not.toContain('name="keywords"');
  });

  it('an old slug answers 301 to the current one', async () => {
    const res = await request(app).get('/blog/old-pricing');
    expect(res.status).toBe(301);
    expect(res.headers.location).toBe('/blog/price-a-class');
  });

  it('records a page view', async () => {
    await request(app).get('/blog/price-a-class');
    // recordView is fire-and-forget; give it a moment.
    await new Promise((r) => setTimeout(r, 200));
    const row = await prisma.marketingEvent.findFirst({ where: { path: '/blog/price-a-class' } });
    expect(row?.views).toBe(1);
  });
});

describe('archives', () => {
  it('category page lists its posts and is indexable', async () => {
    const res = await request(app).get('/blog/category/pricing');
    expect(res.status).toBe(200);
    expect(res.text).toContain('How to price a class');
    expect(res.text).toContain('index, follow');
  });

  it('tag page is noindex', async () => {
    const res = await request(app).get('/blog/tag/kiln');
    expect(res.status).toBe(200);
    expect(res.text).toContain('<meta name="robots" content="noindex, follow">');
  });

  it('author page carries ProfilePage data', async () => {
    const res = await request(app).get('/blog/author/maya');
    expect(res.status).toBe(200);
    expect(res.text).toContain('"@type":"ProfilePage"');
  });

  it('shows the author location as typed, on the page and in ProfilePage', async () => {
    const res = await request(app).get('/blog/author/maya');
    expect(res.status).toBe(200);
    // Capitalisation survives: the slug is the only lower-cased field.
    expect(res.text).toContain('Kolkata, West Bengal');
    expect(res.text).toContain('"address":"Kolkata, West Bengal"');
  });

  it('renders no location element for an author without one', async () => {
    await prisma.blogAuthor.create({ data: { slug: 'quiet', name: 'Quiet One' } });
    const res = await request(app).get('/blog/author/quiet');
    expect(res.status).toBe(200);
    // No empty element where the location would have been. The class name
    // itself is in the inlined stylesheet either way, so match the element.
    expect(res.text).not.toContain('<p class="blog-hero-location">');
  });

  it('301s an old author address to the current one', async () => {
    const author = await prisma.blogAuthor.findUniqueOrThrow({ where: { slug: 'maya' } });
    await prisma.blogAuthorRedirect.create({ data: { fromSlug: 'ca', authorId: author.id } });

    const res = await request(app).get('/blog/author/ca');
    expect(res.status).toBe(301);
    expect(res.headers.location).toBe('/blog/author/maya');
  });

  it('unknown archives are 404', async () => {
    expect((await request(app).get('/blog/category/nope')).status).toBe(404);
    expect((await request(app).get('/blog/tag/nope')).status).toBe(404);
    expect((await request(app).get('/blog/author/nope')).status).toBe(404);
  });
});

describe('feed and sitemap', () => {
  it('RSS lists public posts only', async () => {
    const res = await request(app).get('/blog/feed.xml');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/rss\+xml/);
    expect(res.text).toContain(`<link>${SITE}/blog/price-a-class</link>`);
    expect(res.text).not.toContain('future');
    expect(res.text).not.toContain('drafty');
  });

  it('sitemap.xml includes indexable blog URLs with lastmod', async () => {
    const res = await request(app).get('/sitemap.xml');
    expect(res.status).toBe(200);
    expect(res.text).toMatch(new RegExp(`<loc>${SITE}/blog/price-a-class</loc><lastmod>[^<]+</lastmod>`));
    expect(res.text).toContain(`<loc>${SITE}/blog</loc>`);
    expect(res.text).toContain(`<loc>${SITE}/blog/category/pricing</loc>`);
    expect(res.text).not.toContain('/blog/quiet');
    expect(res.text).not.toContain('/blog/future');
    expect(res.text).not.toContain('/blog/drafty');
    expect(res.text).not.toContain('/blog/tag/');
  });

  it('the publisher logo is served', async () => {
    const res = await request(app).get('/logo.svg');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/svg/);
    expect(String(res.body)).toMatch(/^<svg/);
  });
});

describe('site navigation', () => {
  it('the header links to the blog', async () => {
    const res = await request(app).get('/');
    expect(res.text).toContain('<a href="/blog">Blog</a>');
  });
});

describe('custom structured data', () => {
  /** Every JSON-LD block on the page, parsed. */
  async function blocks(slug = 'price-a-class'): Promise<Record<string, unknown>[]> {
    const res = await request(app).get(`/blog/${slug}`);
    expect(res.status).toBe(200);
    return [...res.text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) =>
      JSON.parse(m[1]!.replace(/\u003c/g, '<')),
    );
  }

  const types = (list: Record<string, unknown>[]) => list.map((b) => b['@type']);

  async function setSchema(json: string, mode: 'EXTEND' | 'REPLACE' = 'EXTEND') {
    await prisma.blogPost.update({ where: { slug: 'price-a-class' }, data: { schemaJson: json, schemaMode: mode } });
  }

  it('writes BlogPosting, BreadcrumbList and FAQPage on its own', async () => {
    expect(types(await blocks())).toEqual(['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  });

  it('adds a block the blog could not have known about', async () => {
    await setSchema(JSON.stringify({ '@type': 'HowTo', name: 'Price a class', step: [] }));

    const list = await blocks();
    expect(types(list)).toEqual(['BlogPosting', 'BreadcrumbList', 'FAQPage', 'HowTo']);
    // Missing @context is filled in rather than refused: leaving it out is the
    // commonest slip and the block means nothing without it.
    expect(list[3]!['@context']).toBe('https://schema.org');
  });

  it('never puts two blocks of one type on a page', async () => {
    await setSchema(JSON.stringify({ '@type': 'BlogPosting', headline: 'Mine, not yours' }));

    const list = await blocks();
    expect(types(list)).toEqual(['BreadcrumbList', 'FAQPage', 'BlogPosting']);
    expect(list.filter((b) => b['@type'] === 'BlogPosting')).toHaveLength(1);
    expect(list[2]!.headline).toBe('Mine, not yours');
  });

  it('replaces everything when asked to', async () => {
    await setSchema(JSON.stringify([{ '@type': 'WebPage', name: 'Just this' }]), 'REPLACE');

    expect(types(await blocks())).toEqual(['WebPage']);
  });

  it('keeps the generated schema when REPLACE is set but nothing is written', async () => {
    // Otherwise switching the radio and saving would silently strip the post.
    await setSchema('   ', 'REPLACE');

    expect(types(await blocks())).toEqual(['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  });

  it('reads a @graph as well as a bare object or a list', async () => {
    await setSchema(JSON.stringify({ '@graph': [{ '@type': 'HowTo', name: 'A' }, { '@type': 'Person', name: 'B' }] }));

    expect(types(await blocks())).toEqual(['BlogPosting', 'BreadcrumbList', 'FAQPage', 'HowTo', 'Person']);
  });

  it('falls back to the generated schema if the stored text does not parse', async () => {
    // The API will not let a post be published like this, but a row edited by
    // hand must still render a page rather than broken markup.
    await setSchema('{ "@type": "HowTo", ');

    const res = await request(app).get('/blog/price-a-class');
    expect(res.status).toBe(200);
    expect(types(await blocks())).toEqual(['BlogPosting', 'BreadcrumbList', 'FAQPage']);
    expect(res.text).not.toContain('"@type": "HowTo", </script>');
  });

  it('cannot be used to close the script tag', async () => {
    await setSchema(JSON.stringify({ '@type': 'HowTo', name: '</script><script>alert(1)</script>' }));

    const res = await request(app).get('/blog/price-a-class');
    expect(res.text).not.toContain('</script><script>alert(1)');
    expect(res.text).toContain('\u003c/script');
    // And it is still real JSON-LD on the other side of the escaping.
    const list = await blocks();
    expect(list[3]!.name).toBe('</script><script>alert(1)</script>');
  });
});

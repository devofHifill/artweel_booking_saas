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
    data: { slug: 'maya', name: 'Maya Ortiz', role: 'Writer', bio: 'Writes things.' },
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

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import sharp from 'sharp';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { resetDb } from '../helpers/fixtures';
import { signUpStudio, TEST_PASSWORD } from '../helpers/api';
import { resetRateLimits } from '../../src/middleware/rate-limit';
import { grantPlatformAdmin } from '../../src/modules/platform/platform.service';

/**
 * The blog admin API (BLOG-PLAN.md, Phase 2): who gets in, what a writer and
 * an editor may each do, publishing and scheduling, slug changes, edit
 * conflicts, revisions, preview links, authors/categories and images.
 */

const app = createApp();
type Headers = { Authorization: string };

let editor: Headers;
let writer: Headers;
let writerUserId: string;
let outsider: Headers;
let adminHeaders: Headers;

beforeAll(async () => {
  await prisma.$connect();
});
afterAll(async () => {
  await prisma.$disconnect();
});

/** A user with no studio — how an SEO writer signs up. */
async function signUpPerson(email: string): Promise<{ userId: string; headers: Headers }> {
  resetRateLimits();
  const res = await request(app).post('/api/auth/register').send({ email, password: TEST_PASSWORD, name: 'Writer' });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { userId: res.body.user.id, headers: { Authorization: `Bearer ${res.body.tokens.accessToken}` } };
}

beforeEach(async () => {
  await resetDb();
  resetRateLimits();

  const admin = await signUpStudio(app, { organizationName: 'Platform Co' });
  await grantPlatformAdmin({ email: admin.email });
  adminHeaders = admin.headers;
  editor = admin.headers;

  const w = await signUpPerson('writer@seo.test');
  writer = w.headers;
  writerUserId = w.userId;
  const grant = await request(app).post('/api/platform/blog-access').set(adminHeaders).send({ email: 'writer@seo.test', role: 'WRITER' });
  expect(grant.status).toBe(201);

  outsider = (await signUpStudio(app, { organizationName: 'Ordinary Studio' })).headers;
});

const api = (h: Headers) => ({
  get: (path: string) => request(app).get(`/api/blog-admin${path}`).set(h),
  post: (path: string, body: object = {}) => request(app).post(`/api/blog-admin${path}`).set(h).send(body),
  patch: (path: string, body: object) => request(app).patch(`/api/blog-admin${path}`).set(h).send(body),
  del: (path: string) => request(app).delete(`/api/blog-admin${path}`).set(h),
});

async function draft(h: Headers, body: object = {}) {
  const res = await api(h).post('/posts', { title: 'Pricing a class', contentHtml: '<p>Body text here.</p>', ...body });
  expect(res.status).toBe(201);
  return res.body.post as { id: string; slug: string; updatedAt: string; state: string };
}

describe('who gets in', () => {
  it('outsiders get the plain 404, whatever they send', async () => {
    expect((await request(app).get('/api/blog-admin/me')).status).toBe(404);
    expect((await api(outsider).get('/me')).status).toBe(404);
    expect((await api(outsider).post('/posts', { title: 'x' })).status).toBe(404);
  });

  it('a platform admin is an editor; a granted writer is a writer', async () => {
    expect((await api(editor).get('/me')).body.role).toBe('EDITOR');
    const me = await api(writer).get('/me');
    expect(me.body.role).toBe('WRITER');
    expect(me.body.ctaBlocks).toEqual([{ key: 'start-trial', label: 'Start free trial' }]);
  });

  it('revoking takes effect on the next request', async () => {
    expect((await request(app).delete(`/api/platform/blog-access/${writerUserId}`).set(adminHeaders)).status).toBe(204);
    expect((await api(writer).get('/me')).status).toBe(404);
  });

  it('only platform admins can grant, and only to existing accounts', async () => {
    expect((await request(app).post('/api/platform/blog-access').set(writer).send({ email: 'x@y.test', role: 'EDITOR' })).status).toBe(404);
    const missing = await request(app).post('/api/platform/blog-access').set(adminHeaders).send({ email: 'nobody@y.test', role: 'WRITER' });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('USER_NOT_FOUND');
  });

  it('changing a role revokes the old grant and keeps it as the record', async () => {
    await request(app).post('/api/platform/blog-access').set(adminHeaders).send({ email: 'writer@seo.test', role: 'EDITOR' });
    const rows = await prisma.blogAccess.findMany({ where: { userId: writerUserId }, orderBy: { grantedAt: 'asc' } });
    expect(rows.map((r) => [r.role, r.revokedAt === null])).toEqual([
      ['WRITER', false],
      ['EDITOR', true],
    ]);
    expect((await api(writer).get('/me')).body.role).toBe('EDITOR');
    const list = await request(app).get('/api/platform/blog-access').set(adminHeaders);
    expect(list.body.items).toHaveLength(1);
  });
});

describe('drafts', () => {
  it('a new post is a draft with a slug from its title, sanitised and measured', async () => {
    const post = await draft(writer, { contentHtml: `<h1>Big</h1><p onclick="x()">${'word '.repeat(300)}</p><script>bad()</script>` });
    const full = (await api(writer).get(`/posts/${post.id}`)).body.post;
    expect(full).toMatchObject({ slug: 'pricing-a-class', status: 'DRAFT', state: 'DRAFT', readingMinutes: 2 });
    expect(full.contentHtml).toMatch(/^<h2>Big<\/h2><p>/);
    expect(full.contentHtml).not.toMatch(/script|onclick/);
  });

  it('a second post with the same title gets the next free slug', async () => {
    await draft(writer);
    expect((await draft(writer)).slug).toBe('pricing-a-class-2');
  });

  it('rejects unknown fields and unsafe image URLs', async () => {
    const extra = await api(writer).post('/posts', { title: 'x', status: 'PUBLISHED' });
    expect(extra.status).toBe(422);
    const bad = await api(writer).post('/posts', { title: 'x', cover: { url: 'javascript:alert(1)', alt: '', width: null, height: null } });
    expect(bad.status).toBe(422);
  });

  it('tags are created by name and de-duplicated', async () => {
    const post = await draft(writer);
    const res = await api(writer).patch(`/posts/${post.id}`, { tags: ['No-shows', 'no shows', 'Kilns'] });
    expect(res.status).toBe(200);
    expect(res.body.post.tags.map((t: { slug: string }) => t.slug)).toEqual(['kilns', 'no-shows']);
    expect((await api(writer).get('/tags')).body.items).toHaveLength(2);
  });

  it('the search finds posts by title', async () => {
    await draft(writer, { title: 'Kiln maintenance' });
    await draft(writer, { title: 'Wheel care' });
    const res = await api(writer).get('/posts?q=kiln');
    expect(res.body.items.map((p: { title: string }) => p.title)).toEqual(['Kiln maintenance']);
  });
});

describe('what a writer may not do', () => {
  it('cannot publish, unpublish, archive or delete', async () => {
    const post = await draft(writer);
    for (const call of [
      api(writer).post(`/posts/${post.id}/publish`),
      api(writer).post(`/posts/${post.id}/unpublish`),
      api(writer).post(`/posts/${post.id}/archive`),
      api(writer).del(`/posts/${post.id}`),
    ]) {
      const res = await call;
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('BLOG_EDITOR_ONLY');
    }
  });

  it('cannot edit a post once it is published or scheduled', async () => {
    const post = await draft(writer);
    await api(editor).post(`/posts/${post.id}/publish`);
    const res = await api(writer).patch(`/posts/${post.id}`, { title: 'Changed' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('BLOG_WRITER_DRAFTS_ONLY');
  });

  it('cannot create authors or categories', async () => {
    expect((await api(writer).post('/authors', { name: 'A' })).status).toBe(403);
    expect((await api(writer).post('/categories', { name: 'C' })).status).toBe(403);
  });
});

describe('publishing', () => {
  it('publish now makes the post public and records who did it', async () => {
    const post = await draft(writer);
    const res = await api(editor).post(`/posts/${post.id}/publish`);
    expect(res.status).toBe(200);
    expect(res.body.post.state).toBe('PUBLISHED');
    expect((await request(app).get(`/blog/${post.slug}`)).status).toBe(200);
    const log = await prisma.platformAuditLog.findFirst({ where: { action: 'blog.post.publish', targetId: post.id } });
    expect(log?.targetType).toBe('blog_post');
  });

  it('a future time schedules it: not public until then', async () => {
    const post = await draft(writer);
    const at = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
    const res = await api(editor).post(`/posts/${post.id}/publish`, { at });
    expect(res.body.post.state).toBe('SCHEDULED');
    expect((await request(app).get(`/blog/${post.slug}`)).status).toBe(404);
    expect((await api(editor).get('/posts?status=SCHEDULED')).body.items).toHaveLength(1);
  });

  it('refuses to publish an empty post', async () => {
    const post = await draft(writer, { contentHtml: '<p> </p>' });
    const res = await api(editor).post(`/posts/${post.id}/publish`);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('BLOG_POST_EMPTY');
  });

  it('unpublish hides it; publishing again keeps the original date', async () => {
    const post = await draft(writer);
    const first = await api(editor).post(`/posts/${post.id}/publish`);
    await api(editor).post(`/posts/${post.id}/unpublish`);
    expect((await request(app).get(`/blog/${post.slug}`)).status).toBe(404);
    const again = await api(editor).post(`/posts/${post.id}/publish`);
    expect(again.body.post.publishedAt).toBe(first.body.post.publishedAt);
  });

  it('a published post cannot be deleted; a draft can', async () => {
    const post = await draft(writer);
    await api(editor).post(`/posts/${post.id}/publish`);
    expect((await api(editor).del(`/posts/${post.id}`)).body.error.code).toBe('BLOG_POST_PUBLISHED');
    await api(editor).post(`/posts/${post.id}/archive`);
    expect((await api(editor).del(`/posts/${post.id}`)).status).toBe(204);
    expect((await api(editor).get(`/posts/${post.id}`)).status).toBe(404);
  });
});

describe('addresses', () => {
  it('renaming a published post redirects the old address; renaming back removes it', async () => {
    const post = await draft(writer);
    await api(editor).post(`/posts/${post.id}/publish`);
    const renamed = await api(editor).patch(`/posts/${post.id}`, { slug: 'class-pricing' });
    expect(renamed.status).toBe(200);
    const old = await request(app).get('/blog/pricing-a-class');
    expect(old.status).toBe(301);
    expect(old.headers.location).toBe('/blog/class-pricing');

    await api(editor).patch(`/posts/${post.id}`, { slug: 'pricing-a-class' });
    expect((await request(app).get('/blog/pricing-a-class')).status).toBe(200);
    expect((await request(app).get('/blog/class-pricing')).headers.location).toBe('/blog/pricing-a-class');
    expect(await prisma.blogRedirect.count({ where: { fromSlug: 'pricing-a-class' } })).toBe(0);
  });

  it('renaming a draft leaves no redirect behind', async () => {
    const post = await draft(writer);
    await api(writer).patch(`/posts/${post.id}`, { slug: 'other-name' });
    expect(await prisma.blogRedirect.count()).toBe(0);
  });

  it('refuses a taken, reserved or malformed slug', async () => {
    const a = await draft(writer);
    const b = await draft(writer, { title: 'Second' });
    expect((await api(writer).patch(`/posts/${b.id}`, { slug: a.slug })).body.error.code).toBe('BLOG_SLUG_TAKEN');
    expect((await api(writer).patch(`/posts/${b.id}`, { slug: 'category' })).body.error.code).toBe('BLOG_SLUG_INVALID');
    expect((await api(writer).patch(`/posts/${b.id}`, { slug: 'Bad Slug!' })).body.error.code).toBe('BLOG_SLUG_INVALID');
  });

  it("an old address of one post cannot be taken by another", async () => {
    const a = await draft(writer);
    await api(editor).post(`/posts/${a.id}/publish`);
    await api(editor).patch(`/posts/${a.id}`, { slug: 'renamed' });
    const b = await draft(writer, { title: 'Second' });
    expect((await api(writer).patch(`/posts/${b.id}`, { slug: 'pricing-a-class' })).body.error.code).toBe('BLOG_SLUG_TAKEN');
  });
});

describe('two people editing', () => {
  it('a save based on an old version is refused with the current post', async () => {
    const post = await draft(writer);
    const first = await api(writer).patch(`/posts/${post.id}`, { title: 'Mine', baseUpdatedAt: post.updatedAt });
    expect(first.status).toBe(200);
    const late = await api(editor).patch(`/posts/${post.id}`, { title: 'Theirs', baseUpdatedAt: post.updatedAt });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('BLOG_EDIT_CONFLICT');
    expect(late.body.post.title).toBe('Mine');
  });
});

describe('revisions', () => {
  it('quick saves by one person share a revision; another person starts a new one; restore works', async () => {
    const post = await draft(writer, { contentHtml: '<p>v1</p>' });
    await api(writer).patch(`/posts/${post.id}`, { contentHtml: '<p>v2</p>' });
    await api(writer).patch(`/posts/${post.id}`, { contentHtml: '<p>v3</p>' });
    let revs = (await api(writer).get(`/posts/${post.id}/revisions`)).body.items;
    expect(revs).toHaveLength(1);

    await api(editor).patch(`/posts/${post.id}`, { contentHtml: '<p>editor</p>' });
    revs = (await api(writer).get(`/posts/${post.id}/revisions`)).body.items;
    expect(revs).toHaveLength(2);
    expect(revs[1].savedByEmail).toBe('writer@seo.test');

    const restored = await api(writer).post(`/posts/${post.id}/revisions/${revs[1].id}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.body.post.contentHtml).toBe('<p>v3</p>');
  });

  it('a restore inside the grouping window keeps the version it replaced', async () => {
    const post = await draft(writer, { contentHtml: '<p>first</p>' });
    const later = await api(writer).patch(`/posts/${post.id}`, { contentHtml: '<p>second</p>' });
    expect(later.status).toBe(200);
    // Both saves fold into one revision (same person, same 10 minutes).
    let revs = (await api(writer).get(`/posts/${post.id}/revisions`)).body.items;
    expect(revs).toHaveLength(1);

    // Make an older revision to restore, by someone else.
    await api(editor).patch(`/posts/${post.id}`, { contentHtml: '<p>editor</p>' });
    await api(writer).patch(`/posts/${post.id}`, { contentHtml: '<p>third</p>' });
    revs = (await api(writer).get(`/posts/${post.id}/revisions`)).body.items;
    const editorRev = revs.find((r: { savedByEmail: string }) => r.savedByEmail !== 'writer@seo.test');

    await api(writer).post(`/posts/${post.id}/revisions/${editorRev.id}/restore`);
    const after = (await api(writer).get(`/posts/${post.id}/revisions`)).body.items;
    expect(after).toHaveLength(revs.length + 1);
    const bodies = await Promise.all(
      after.map(async (r: { id: string }) => {
        const res = await api(writer).post(`/posts/${post.id}/revisions/${r.id}/restore`);
        return res.body.post.contentHtml;
      }),
    );
    expect(bodies).toContain('<p>third</p>');
  });
});

describe('preview links', () => {
  it('shows a draft to anyone with the link, never indexed or cached', async () => {
    const post = await draft(writer);
    const link = await api(writer).post(`/posts/${post.id}/preview`);
    const path = new URL(link.body.url).pathname;
    const res = await request(app).get(path);
    expect(res.status).toBe(200);
    expect(res.text).toContain('This is a draft and not public.');
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.text).toContain('<meta name="robots" content="noindex, follow">');
  });

  it('a tampered link is a 404', async () => {
    const post = await draft(writer);
    const link = await api(writer).post(`/posts/${post.id}/preview`);
    const path = new URL(link.body.url).pathname;
    expect((await request(app).get(`${path.slice(0, -2)}xx`)).status).toBe(404);
    expect((await request(app).get('/blog/_preview/nonsense')).status).toBe(404);
  });
});

describe('the SEO panel fields', () => {
  it('saves the share text, nofollow and the focus keyword, and gives them back', async () => {
    const post = await draft(writer);
    const res = await api(writer).patch(`/posts/${post.id}`, {
      seoTitle: 'Pricing a pottery class',
      metaDescription: 'What a searcher reads.',
      socialTitle: 'Something punchier',
      socialDescription: 'What a scroller reads.',
      nofollow: true,
      focusKeyword: 'pottery class pricing',
    });
    expect(res.status).toBe(200);
    expect(res.body.post).toMatchObject({
      socialTitle: 'Something punchier',
      socialDescription: 'What a scroller reads.',
      nofollow: true,
      focusKeyword: 'pottery class pricing',
    });

    // Re-reading gives the same values, so the keyword is the desk's and not
    // one writer's browser.
    const again = (await api(editor).get(`/posts/${post.id}`)).body.post;
    expect(again.focusKeyword).toBe('pottery class pricing');
    expect(again.socialTitle).toBe('Something punchier');
  });

  it('a new post starts with every SEO field empty', async () => {
    const post = await draft(writer);
    const body = (await api(writer).get(`/posts/${post.id}`)).body.post;
    expect(body).toMatchObject({
      seoTitle: '',
      metaDescription: '',
      socialTitle: '',
      socialDescription: '',
      noindex: false,
      nofollow: false,
      focusKeyword: '',
    });
  });
});

describe('authors and categories', () => {
  it('an editor manages them; a duplicate address is refused; deleting an author keeps the post', async () => {
    const a = await api(editor).post('/authors', { name: 'Maya Ortiz', role: 'Writer' });
    expect(a.status).toBe(201);
    expect(a.body.author.slug).toBe('maya-ortiz');
    expect((await api(editor).post('/authors', { name: 'Maya Ortiz' })).body.error.code).toBe('BLOG_SLUG_TAKEN');

    const c = await api(editor).post('/categories', { name: 'Pricing & Money' });
    expect(c.body.category.slug).toBe('pricing-and-money');

    const post = await draft(writer, { authorId: a.body.author.id, categoryId: c.body.category.id });
    expect((await api(editor).get('/authors')).body.items[0].postCount).toBe(1);

    expect((await api(editor).del(`/authors/${a.body.author.id}`)).status).toBe(204);
    const after = (await api(editor).get(`/posts/${post.id}`)).body.post;
    expect(after.author).toBeNull();
    expect(after.category.name).toBe('Pricing & Money');
  });

  it('keeps an author location exactly as typed, and lower-cases only the slug', async () => {
    const made = await api(editor).post('/authors', {
      name: 'Steve Boyle',
      role: 'SEO Lead',
      location: 'Kolkata, West Bengal',
    });
    expect(made.status).toBe(201);
    expect(made.body.author.location).toBe('Kolkata, West Bengal');
    expect(made.body.author.role).toBe('SEO Lead');
    expect(made.body.author.slug).toBe('steve-boyle');

    // Re-reading it gives the same text back, so nothing lower-cases on save.
    const listed = (await api(editor).get('/authors')).body.items.find(
      (x: { id: string }) => x.id === made.body.author.id,
    );
    expect(listed.location).toBe('Kolkata, West Bengal');

    // An explicit upper-case slug is still a URL, so it comes back lower-cased.
    const patched = await api(editor).patch(`/authors/${made.body.author.id}`, {
      name: 'Steve Boyle',
      slug: 'Steve-B',
      location: 'Kolkata, West Bengal',
    });
    expect(patched.body.author.slug).toBe('steve-b');
    expect(patched.body.author.location).toBe('Kolkata, West Bengal');
  });
});

describe('images', () => {
  it('a writer uploads an image; it is stored as WebP in two sizes and listed', async () => {
    const png = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#e85d2a' } }).png().toBuffer();
    const res = await request(app).post('/api/blog-admin/media').set(writer).attach('file', png, 'cover.png');
    expect(res.status).toBe(201);
    expect(res.body.image).toMatchObject({ width: 1600, height: 800 });
    expect(res.body.image.url).toMatch(/^\/public\/_media\/org\/[0-9a-f-]{36}\/[0-9a-f-]{36}-1600\.webp$/);

    const file = await request(app).get(res.body.image.url);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('image/webp');
    expect((await request(app).get(res.body.image.url.replace('-1600', '-800'))).status).toBe(200);

    expect((await api(writer).get('/media')).body.items[0].url).toBe(res.body.image.url);
  });

  it('refuses a file that is not an image', async () => {
    const res = await request(app).post('/api/blog-admin/media').set(writer).attach('file', Buffer.from('not an image'), 'x.png');
    expect(res.status).toBe(400);
  });

  it('a cover from the library is rendered with a srcset and a 1200×630 JPEG og:image', async () => {
    const png = await sharp({ create: { width: 1800, height: 900, channels: 3, background: '#333' } }).png().toBuffer();
    const img = (await request(app).post('/api/blog-admin/media').set(editor).attach('file', png, 'c.png')).body.image;
    const post = await draft(writer, { cover: { url: img.url, alt: 'A kiln', width: img.width, height: img.height } });
    await api(editor).post(`/posts/${post.id}/publish`);
    const page = await request(app).get(`/blog/${post.slug}`);
    expect(page.text).toContain('srcset="');
    const og = /<meta property="og:image" content="https?:\/\/[^/"]+(\/blog\/_og\/[0-9a-f-]{36}\.jpg)">/.exec(page.text);
    expect(og).not.toBeNull();
    expect(page.text).toContain('<meta property="og:image:width" content="1200">');
    const jpeg = await request(app).get(og![1]!);
    expect(jpeg.status).toBe(200);
    expect(jpeg.headers['content-type']).toContain('image/jpeg');
  });
});

describe('custom structured data', () => {
  const HOWTO = JSON.stringify({ '@type': 'HowTo', name: 'Price a class', step: [] });

  it('saves half-written JSON on a draft rather than losing the work', async () => {
    // Drafts autosave every 20 seconds. If the save refused, an editor
    // mid-block would lose whatever the timer caught.
    const post = await draft(editor);
    const res = await api(editor).patch(`/posts/${post.id}`, { schemaJson: '{ "@type": "HowTo", ' });

    expect(res.status).toBe(200);
    expect(res.body.post.schemaJson).toBe('{ "@type": "HowTo", ');
  });

  it('will not publish a post whose schema does not parse', async () => {
    const post = await draft(editor);
    await api(editor).patch(`/posts/${post.id}`, { schemaJson: '{ "@type": "HowTo", ' });

    const refused = await api(editor).post(`/posts/${post.id}/publish`);
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('BLOG_SCHEMA_INVALID');

    await api(editor).patch(`/posts/${post.id}`, { schemaJson: HOWTO });
    expect(await api(editor).post(`/posts/${post.id}/publish`).then((r) => r.status)).toBe(200);
  });

  it('will not publish a block with no @type', async () => {
    const post = await draft(editor);
    await api(editor).patch(`/posts/${post.id}`, { schemaJson: '{"name": "A thing"}' });

    const res = await api(editor).post(`/posts/${post.id}/publish`);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toContain('@type');
  });

  it('shows what the blog writes, what the editor wrote and what the page gets', async () => {
    const post = await draft(editor);
    await api(editor).patch(`/posts/${post.id}`, {
      schemaJson: JSON.stringify({ '@type': 'BlogPosting', headline: 'Mine' }),
    });

    const res = await api(editor).get(`/posts/${post.id}/schema`);
    expect(res.status).toBe(200);
    expect(res.body.error).toBeNull();
    expect(res.body.generated.map((b: { '@type': string }) => b['@type'])).toEqual(['BlogPosting', 'BreadcrumbList']);
    expect(res.body.custom).toHaveLength(1);
    // The page gets one BlogPosting, and it is the editor's.
    expect(res.body.merged.map((b: { '@type': string }) => b['@type'])).toEqual(['BreadcrumbList', 'BlogPosting']);
    expect(res.body.merged[1].headline).toBe('Mine');
  });

  it('reports a broken schema on that endpoint instead of throwing', async () => {
    const post = await draft(editor);
    await api(editor).patch(`/posts/${post.id}`, { schemaJson: 'nonsense' });

    const res = await api(editor).get(`/posts/${post.id}/schema`);
    expect(res.status).toBe(200);
    expect(res.body.error).toContain('not valid JSON');
    expect(res.body.merged.map((b: { '@type': string }) => b['@type'])).toEqual(['BlogPosting', 'BreadcrumbList']);
  });

  it('a new post starts with no custom schema and in add-to mode', async () => {
    const post = await draft(editor);
    const res = await api(editor).get(`/posts/${post.id}`);

    expect(res.body.post.schemaJson).toBe('');
    expect(res.body.post.schemaMode).toBe('EXTEND');
  });

  it('refuses a schema larger than the column should ever hold', async () => {
    const post = await draft(editor);
    const res = await api(editor).patch(`/posts/${post.id}`, { schemaJson: 'x'.repeat(32 * 1024 + 1) });

    expect(res.status).toBe(422);
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { resetDb } from '../helpers/fixtures';
import { signUpStudio, TEST_PASSWORD } from '../helpers/api';
import { resetRateLimits } from '../../src/middleware/rate-limit';
import { grantPlatformAdmin } from '../../src/modules/platform/platform.service';
import { renderRobots } from '../../src/modules/marketing/render';

/**
 * robots.txt, llms.txt and the sitemap's exclusion list, edited from the
 * dashboard instead of needing a deploy (BookAIHub Blog CMS requirements, §6).
 *
 * The thing being protected is the site's visibility: these three files are
 * where one careless line stops search engines indexing anything, and nothing
 * on the page itself shows it. So the tests care most about the guards —
 * editors only, errors refused, a whole-site block refused without a plain
 * confirmation — and about every save being undoable.
 */

const app = createApp();
type Headers = { Authorization: string };

let editor: Headers;
let writer: Headers;
let outsider: Headers;

beforeAll(async () => {
  await prisma.$connect();
});
afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDb();
  resetRateLimits();

  const admin = await signUpStudio(app, { organizationName: 'Platform Co' });
  await grantPlatformAdmin({ email: admin.email });
  editor = admin.headers;

  resetRateLimits();
  const reg = await request(app)
    .post('/api/auth/register')
    .send({ email: 'writer@seo.test', password: TEST_PASSWORD, name: 'Writer' });
  expect(reg.status).toBe(201);
  writer = { Authorization: `Bearer ${reg.body.tokens.accessToken}` };
  const grant = await request(app)
    .post('/api/platform/blog-access')
    .set(editor)
    .send({ email: 'writer@seo.test', role: 'WRITER' });
  expect(grant.status).toBe(201);

  outsider = (await signUpStudio(app, { organizationName: 'Ordinary Studio' })).headers;
});

const files = (h: Headers) => ({
  get: (key: string) => request(app).get(`/api/site-files/${key}`).set(h),
  save: (key: string, body: object) => request(app).put(`/api/site-files/${key}`).set(h).send(body),
  post: (path: string) => request(app).post(`/api/site-files${path}`).set(h).send({}),
});

const VALID_ROBOTS = `User-agent: *
Allow: /
Disallow: /api/

Sitemap: https://public.test/sitemap.xml
`;

describe('who may edit them', () => {
  it('lets an editor read and save', async () => {
    const before = await files(editor).get('robots');
    expect(before.status).toBe(200);
    expect(before.body.file.isDefault).toBe(true);

    const saved = await files(editor).save('robots', { content: VALID_ROBOTS });
    expect(saved.status).toBe(200);
    expect(saved.body.file.isDefault).toBe(false);
  });

  it('refuses a writer: a crawl rule is not a writer-level change', async () => {
    const res = await files(writer).get('robots');

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('BLOG_EDITOR_ONLY');
    expect(await files(writer).save('robots', { content: VALID_ROBOTS }).then((r) => r.status)).toBe(403);
  });

  it('is a plain 404 for anyone with no blog access at all', async () => {
    // Not 403: the endpoint is not a thing to discover.
    expect(await files(outsider).get('robots').then((r) => r.status)).toBe(404);
    expect(await request(app).get('/api/site-files/robots').then((r) => r.status)).toBe(404);
  });

  it('404s an unknown file rather than inventing one', async () => {
    expect(await files(editor).get('passwords').then((r) => r.status)).toBe(404);
  });
});

describe('robots.txt', () => {
  it('serves the built-in version until someone edits it', async () => {
    const res = await request(app).get('/robots.txt');

    expect(res.status).toBe(200);
    expect(res.type).toContain('text/plain');
    expect(res.text).toBe(renderRobots());
  });

  it('serves what was saved, with no deploy', async () => {
    const content = `${VALID_ROBOTS}Disallow: /secret-launch/\n`;
    expect(await files(editor).save('robots', { content }).then((r) => r.status)).toBe(200);

    const res = await request(app).get('/robots.txt');
    expect(res.text).toBe(content);
    expect(res.text).toContain('Disallow: /secret-launch/');
  });

  it('refuses lines a crawler cannot read', async () => {
    const res = await files(editor).save('robots', { content: 'User-agent: *\nthis is not a rule\n' });

    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('Line 2');
    // And nothing changed.
    expect(await request(app).get('/robots.txt').then((r) => r.text)).toBe(renderRobots());
  });

  it('refuses a rule that applies to nobody', async () => {
    const res = await files(editor).save('robots', { content: 'Disallow: /api/\n' });

    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('User-agent');
  });

  it('refuses to hide the whole site unless that is said plainly', async () => {
    const content = 'User-agent: *\nDisallow: /\n\nSitemap: https://public.test/sitemap.xml\n';

    const refused = await files(editor).save('robots', { content });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('ROBOTS_BLOCKS_EVERYTHING');
    expect(await request(app).get('/robots.txt').then((r) => r.text)).toBe(renderRobots());

    // It is a real choice, not a wall: confirmed, it goes through.
    const done = await files(editor).save('robots', { content, confirmBlocksEverything: true });
    expect(done.status).toBe(200);
    expect(done.body.file.blocksEverything).toBe(true);
    expect(await request(app).get('/robots.txt').then((r) => r.text)).toBe(content);
  });

  it('warns about a missing sitemap line without refusing the save', async () => {
    const res = await files(editor).save('robots', { content: 'User-agent: *\nAllow: /\n' });

    expect(res.status).toBe(200);
    const warnings = res.body.file.problems.filter((p: { severity: string }) => p.severity === 'warning');
    expect(warnings.map((p: { message: string }) => p.message).join(' ')).toContain('sitemap.xml');
  });

  it('checks text without saving it', async () => {
    const res = await request(app)
      .post('/api/site-files/robots/check')
      .set(editor)
      .send({ content: 'User-agent: *\nDisallow: /\n' });

    expect(res.status).toBe(200);
    expect(res.body.blocksEverything).toBe(true);
    expect(await request(app).get('/robots.txt').then((r) => r.text)).toBe(renderRobots());
  });
});

describe('history', () => {
  it('keeps what a file was, and puts it back', async () => {
    const first = `${VALID_ROBOTS}Disallow: /one/\n`;
    const second = `${VALID_ROBOTS}Disallow: /two/\n`;

    // The first save of a file has no "before" to keep: the built-in default
    // is always reachable through Restore default instead.
    expect((await files(editor).save('robots', { content: first })).body.file.content).toBe(first);
    expect((await files(editor).get('robots')).body.file.revisions).toHaveLength(0);

    await files(editor).save('robots', { content: second });
    const after = await files(editor).get('robots');
    expect(after.body.file.revisions).toHaveLength(1);
    expect(after.body.file.revisions[0].content).toBe(first);

    const restored = await files(editor).post(`/robots/revisions/${after.body.file.revisions[0].id}/restore`);
    expect(restored.status).toBe(200);
    expect(await request(app).get('/robots.txt').then((r) => r.text)).toBe(first);
    // Restoring is itself a save, so the version it replaced is kept too.
    expect(restored.body.file.revisions.map((r: { content: string }) => r.content)).toContain(second);
  });

  it('answers every call about a file with the same shape', async () => {
    /*
      A save used to answer with the written row alone — no `revisions` — and
      the editor screen read that list straight after saving and crashed. The
      server saved, the page went blank, and nothing in the API said why.
    */
    const saved = await files(editor).save('robots', { content: VALID_ROBOTS });
    const read = await files(editor).get('robots');

    expect(Object.keys(saved.body.file).sort()).toEqual(Object.keys(read.body.file).sort());
    expect(Array.isArray(saved.body.file.revisions)).toBe(true);
    expect(Array.isArray(saved.body.file.problems)).toBe(true);
  });

  it('does not record a save that changed nothing', async () => {
    await files(editor).save('robots', { content: VALID_ROBOTS });
    await files(editor).save('robots', { content: VALID_ROBOTS });

    expect((await files(editor).get('robots')).body.file.revisions).toHaveLength(0);
  });

  it('restores the built-in default by forgetting the row', async () => {
    await files(editor).save('robots', { content: VALID_ROBOTS });

    const res = await files(editor).post('/robots/reset');
    expect(res.status).toBe(200);
    expect(res.body.file.isDefault).toBe(true);
    expect(await request(app).get('/robots.txt').then((r) => r.text)).toBe(renderRobots());
  });

  it("will not restore another file's revision", async () => {
    await files(editor).save('robots', { content: VALID_ROBOTS });
    await files(editor).save('robots', { content: `${VALID_ROBOTS}Disallow: /x/\n` });
    const id = (await files(editor).get('robots')).body.file.revisions[0].id;

    expect(await files(editor).post(`/llms/revisions/${id}/restore`).then((r) => r.status)).toBe(404);
  });

  it('records every change in the platform audit log', async () => {
    await files(editor).save('robots', { content: VALID_ROBOTS });
    await files(editor).post('/robots/reset');

    const rows = await prisma.platformAuditLog.findMany({
      where: { targetType: 'site_file' },
      orderBy: { createdAt: 'asc' },
      select: { action: true, targetId: true },
    });
    expect(rows.map((r) => r.action)).toEqual(['site_file.update', 'site_file.reset']);
    expect(rows.every((r) => r.targetId === 'ROBOTS')).toBe(true);
  });
});

describe('llms.txt', () => {
  it('serves a draft built from the live site before anyone edits it', async () => {
    const res = await request(app).get('/llms.txt');

    expect(res.status).toBe(200);
    expect(res.type).toContain('text/plain');
    expect(res.text).toContain('# BookAIHub');
    // Real pages, with their real descriptions — not a placeholder.
    expect(res.text).toContain('/pricing)');
    expect(res.text).toContain('/for/pottery)');
  });

  it('serves what was saved instead', async () => {
    const content = '# BookAIHub\n\n> Hand-written.\n';
    expect(await files(editor).save('llms', { content }).then((r) => r.status)).toBe(200);

    expect(await request(app).get('/llms.txt').then((r) => r.text)).toBe(content);
  });

  it('takes any text: it is Markdown, not a rule file', async () => {
    const res = await files(editor).save('llms', { content: 'not a rule: at all\n## heading\n' });

    expect(res.status).toBe(200);
    expect(res.body.file.problems).toBeUndefined();
  });

  it('refuses a file too large to be a map of anything', async () => {
    const res = await files(editor).save('llms', { content: 'x'.repeat(64 * 1024 + 1) });

    expect(res.status).toBe(422);
  });
});

describe('the sitemap', () => {
  it('dates the pages that have a real date, and leaves the rest undated', async () => {
    const res = await request(app).get('/sitemap.xml');

    expect(res.status).toBe(200);
    // The dated guides carry lastmod...
    expect(res.text).toMatch(/<loc>[^<]*\/guides\/[^<]*<\/loc><lastmod>/);
    // ...and the home page, which has no date, does not get an invented one.
    const home = res.text.split('\n').find((line) => /<loc>[^<]*<\/loc>/.test(line) && !line.includes('/</loc>'));
    expect(home).toBeDefined();
    expect(res.text).toMatch(/<loc>https:\/\/[^/]+<\/loc><priority>1\.0<\/priority>/);
  });

  it('leaves out the paths on the exclusion list', async () => {
    const before = await request(app).get('/sitemap.xml');
    expect(before.text).toContain('/pricing</loc>');

    const saved = await files(editor).save('sitemap-exclusions', {
      content: '# Not this one\n/pricing\n\n/support\n',
    });
    expect(saved.status).toBe(200);

    const after = await request(app).get('/sitemap.xml');
    expect(after.text).not.toContain('/pricing</loc>');
    expect(after.text).not.toContain('/support</loc>');
    // And it took nothing else with it.
    expect(after.text).toContain('/for/pottery</loc>');
  });

  it('accepts a full address on the exclusion list, not only a path', async () => {
    await files(editor).save('sitemap-exclusions', { content: 'https://public.test/pricing\n' });

    expect(await request(app).get('/sitemap.xml').then((r) => r.text)).not.toContain('/pricing</loc>');
  });

  it('excludes nothing by default', async () => {
    const res = await request(app).get('/sitemap.xml');

    const locs = res.text.match(/<loc>/g) ?? [];
    expect(locs.length).toBeGreaterThan(20);
  });
});

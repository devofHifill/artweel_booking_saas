import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { resetDb } from '../helpers/fixtures';
import { signUpStudio, TEST_PASSWORD } from '../helpers/api';
import { resetRateLimits } from '../../src/middleware/rate-limit';
import { grantPlatformAdmin } from '../../src/modules/platform/platform.service';
import { renderSiteShell } from '../../src/modules/marketing/landing';
import {
  DEFAULT_TRACKING,
  GOOGLE_SITE_VERIFICATION,
  type TrackingSettings,
  checkTracking,
  normalizeTracking,
  parseTracking,
  setTrackingForTests,
  siteTracking,
  verificationLost,
} from '../../src/modules/marketing/tracking';

/**
 * Tracking and verification (BookAIHub Blog CMS requirements, §5).
 *
 * Three things are being protected, and they are what these tests are about:
 *
 * 1. The Search Console verification tag, which moved out of a constant in
 *    landing.ts into an editable setting. It must keep being served exactly
 *    as it was, and must not be droppable by accident.
 * 2. The <head> of every public page, which is now editable text. Only a
 *    platform admin may touch it — a blog EDITOR may paste IDs, not script.
 * 3. Visitors who have not been counted, and visitors counted twice.
 */

const app = createApp();
type Headers = { Authorization: string };

/** A platform admin, who is therefore also a blog EDITOR. */
let admin: Headers;
/** A blog EDITOR with no platform grant: the SEO desk. */
let editor: Headers;
let writer: Headers;
let outsider: Headers;

beforeAll(async () => {
  await prisma.$connect();
});
afterAll(async () => {
  await prisma.$disconnect();
});

async function register(email: string, role: 'WRITER' | 'EDITOR'): Promise<Headers> {
  resetRateLimits();
  const reg = await request(app).post('/api/auth/register').send({ email, password: TEST_PASSWORD, name: email });
  expect(reg.status).toBe(201);
  const grant = await request(app).post('/api/platform/blog-access').set(admin).send({ email, role });
  expect(grant.status).toBe(201);
  return { Authorization: `Bearer ${reg.body.tokens.accessToken}` };
}

beforeEach(async () => {
  await resetDb();
  resetRateLimits();
  // The settings are read from a process-wide cache, so a test that saved
  // would otherwise leak into the next one through it rather than the
  // database. Put the built-in defaults back by hand.
  setTrackingForTests({});

  const owner = await signUpStudio(app, { organizationName: 'Platform Co' });
  await grantPlatformAdmin({ email: owner.email });
  admin = owner.headers;

  editor = await register('editor@seo.test', 'EDITOR');
  writer = await register('writer@seo.test', 'WRITER');
  outsider = (await signUpStudio(app, { organizationName: 'Ordinary Studio' })).headers;
  resetRateLimits();
});

const api = (h: Headers) => ({
  get: () => request(app).get('/api/site-tracking').set(h),
  check: (settings: object) => request(app).post('/api/site-tracking/check').set(h).send(settings),
  save: (settings: object, confirm?: object) =>
    request(app).put('/api/site-tracking').set(h).send({ settings, confirm }),
  post: (path: string, body: object = {}) => request(app).post(`/api/site-tracking${path}`).set(h).send(body),
});

/** The defaults, as the screen sends them back. */
const fields = (over: Partial<TrackingSettings> = {}) => ({ ...DEFAULT_TRACKING, ...over });

const home = () => request(app).get('/');

// --- Reading and writing the settings --------------------------------------

describe('who may change what', () => {
  it('starts with the verification tag the site already served, and nothing else', async () => {
    const res = await api(editor).get();
    expect(res.status).toBe(200);
    expect(res.body.isDefault).toBe(true);
    expect(res.body.settings.gscTag).toBe(GOOGLE_SITE_VERIFICATION);
    expect(res.body.settings.gscEnabled).toBe(true);
    expect(res.body.settings.ga4Enabled).toBe(false);
    expect(res.body.settings.gtmEnabled).toBe(false);

    const page = await home();
    expect(page.text).toContain(`<meta name="google-site-verification" content="${GOOGLE_SITE_VERIFICATION}">`);
    expect(page.text).not.toContain('googletagmanager.com');
  });

  it('is an editor\'s screen: a writer is refused and a stranger sees nothing', async () => {
    const refused = await api(writer).get();
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('BLOG_EDITOR_ONLY');

    expect((await api(outsider).get()).status).toBe(404);
    expect((await request(app).get('/api/site-tracking')).status).toBe(404);
    expect((await api(writer).save(fields({ ga4Id: 'G-ABCD1234', ga4Enabled: true }))).status).toBe(403);
  });

  it('lets an editor paste a measurement ID, and the next page carries it', async () => {
    const saved = await api(editor).save(fields({ ga4Id: 'G-ABCD123456', ga4Enabled: true }));
    expect(saved.status).toBe(200);
    expect(saved.body.isDefault).toBe(false);
    expect(saved.body.updatedByEmail).toBe('editor@seo.test');

    const page = await home();
    expect(page.text).toContain('https://www.googletagmanager.com/gtag/js?id=');
    expect(page.text).toContain('G-ABCD123456');
    // Still verified, and only once.
    expect(page.text.match(/google-site-verification/g)).toHaveLength(1);
  });

  it('keeps the custom code boxes for platform admins only', async () => {
    const code = fields({ headHtml: '<script>window.x=1</script>' });

    const refused = await api(editor).save(code);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('TRACKING_CODE_ADMIN_ONLY');
    expect((await api(editor).get()).body.canEditCode).toBe(false);

    const allowed = await api(admin).save(code);
    expect(allowed.status).toBe(200);
    expect(allowed.body.canEditCode).toBe(true);
    expect((await home()).text).toContain('<script>window.x=1</script>');

    // The editor may still change everything else, as long as the code it
    // sends back is the code that is already stored.
    const ids = await api(editor).save(fields({ ...code, ga4Id: 'G-ABCD123456', ga4Enabled: true }));
    expect(ids.status).toBe(200);
  });

  it('will not let an editor change the allowed domains either', async () => {
    const res = await api(editor).save(fields({ extraDomains: ['static.hotjar.com'] }));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('TRACKING_CODE_ADMIN_ONLY');
  });

  it('records every save in the audit log, without the code itself', async () => {
    await api(admin).save(fields({ gtmId: 'GTM-ABCD12', gtmEnabled: true, headHtml: '<!-- hi -->' }));
    const rows = await prisma.platformAuditLog.findMany({ where: { targetType: 'site_tracking' } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.action).toBe('site_tracking.update');
    const meta = rows[0]!.metadata as Record<string, unknown>;
    expect(meta.gtm).toBe('GTM-ABCD12');
    expect(meta.customCodeBytes).toBe('<!-- hi -->'.length);
    expect(JSON.stringify(meta)).not.toContain('<!-- hi -->');
  });
});

// --- The mistakes that are refused -----------------------------------------

describe('what it refuses to save', () => {
  it('rejects an ID that is not one', async () => {
    const res = await api(editor).save(fields({ ga4Id: 'UA-12345-6', ga4Enabled: true }));
    expect(res.status).toBe(422);
    expect(res.body.error.details[0].message).toContain('G-');

    const gtm = await api(editor).save(fields({ gtmId: 'G-ABCD1234', gtmEnabled: true }));
    expect(gtm.status).toBe(422);
  });

  it('rejects GA4 through a Tag Manager that is switched off', async () => {
    const res = await api(editor).save(fields({ ga4Id: 'G-ABCD123456', ga4Enabled: true, ga4ViaGtm: true }));
    expect(res.status).toBe(422);
    expect(res.body.error.details[0].message).toContain('nothing would load');
  });

  it('asks before counting every visit twice', async () => {
    const both = fields({
      ga4Id: 'G-ABCD123456',
      ga4Enabled: true,
      gtmId: 'GTM-ABCD12',
      gtmEnabled: true,
    });

    const asked = await api(editor).save(both);
    expect(asked.status).toBe(409);
    expect(asked.body.error.code).toBe('TRACKING_COUNTS_TWICE');

    const confirmed = await api(editor).save(both, { countsTwice: true });
    expect(confirmed.status).toBe(200);
    const page = await home();
    expect(page.text).toContain('G-ABCD123456');
    expect(page.text).toContain('GTM-ABCD12');
  });

  it('loads only the container when GA4 lives inside it', async () => {
    const res = await api(editor).save(
      fields({ ga4Id: 'G-ABCD123456', ga4Enabled: true, ga4ViaGtm: true, gtmId: 'GTM-ABCD12', gtmEnabled: true }),
    );
    expect(res.status).toBe(200);
    expect(res.body.countsTwice).toBe(false);

    const page = await home();
    expect(page.text).toContain('GTM-ABCD12');
    // The ID is recorded, but gtag.js is not loaded for it.
    expect(page.text).not.toContain('gtag/js?id=');
    expect(page.text).not.toContain('G-ABCD123456');
  });

  it('asks before it stops being verified', async () => {
    const off = fields({ gscEnabled: false });
    const asked = await api(editor).save(off);
    expect(asked.status).toBe(409);
    expect(asked.body.error.code).toBe('TRACKING_DROPS_VERIFICATION');
    expect((await home()).text).toContain('google-site-verification');

    expect((await api(editor).save(off, { verification: true })).status).toBe(200);
    expect((await home()).text).not.toContain('google-site-verification');
  });

  it('asks before a different token replaces the one that is working', async () => {
    const res = await api(editor).save(fields({ gscTag: 'a'.repeat(43) }));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TRACKING_DROPS_VERIFICATION');
  });

  it('takes the whole meta tag Google shows you', async () => {
    const res = await api(editor).save(
      fields({ gscTag: '<meta name="google-site-verification" content="' + 'b'.repeat(43) + '" />' }),
      { verification: true },
    );
    expect(res.status).toBe(200);
    expect(res.body.settings.gscTag).toBe('b'.repeat(43));
    expect((await home()).text).toContain(`content="${'b'.repeat(43)}"`);
  });

  it('checks without saving', async () => {
    const res = await api(editor).check(fields({ ga4Id: 'g-abcd123456', ga4Enabled: true, gscEnabled: false }));
    expect(res.status).toBe(200);
    expect(res.body.settings.ga4Id).toBe('G-ABCD123456');
    expect(res.body.verificationLost).toBe(true);
    expect(res.body.problems).toEqual([]);
    expect((await api(editor).get()).body.isDefault).toBe(true);
  });
});

// --- History ---------------------------------------------------------------

describe('history and rollback', () => {
  it('keeps what the settings were, and puts them back', async () => {
    await api(editor).save(fields({ ga4Id: 'G-FIRST12345', ga4Enabled: true }));
    const second = await api(editor).save(fields({ ga4Id: 'G-SECOND1234', ga4Enabled: true }));
    expect(second.body.revisions).toHaveLength(1);
    expect(second.body.revisions[0].settings.ga4Id).toBe('G-FIRST12345');

    const restored = await api(editor).post(`/revisions/${second.body.revisions[0].id}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.body.settings.ga4Id).toBe('G-FIRST12345');
    expect((await home()).text).toContain('G-FIRST12345');
  });

  it('will not let a restore smuggle in custom code', async () => {
    await api(admin).save(fields({ headHtml: '<script>one()</script>' }));
    await api(admin).save(fields({ headHtml: '' }));
    const list = await api(editor).get();
    const withCode = list.body.revisions.find(
      (r: { settings: TrackingSettings }) => r.settings.headHtml.includes('one()'),
    );
    expect(withCode).toBeTruthy();

    const refused = await api(editor).post(`/revisions/${withCode.id}/restore`);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('TRACKING_CODE_ADMIN_ONLY');
    expect((await api(admin).post(`/revisions/${withCode.id}/restore`)).status).toBe(200);
  });

  it('restores the built-in settings, and the tag comes back with them', async () => {
    await api(editor).save(fields({ gscEnabled: false, ga4Id: 'G-ABCD123456', ga4Enabled: true }), {
      verification: true,
    });
    expect((await home()).text).not.toContain('google-site-verification');

    const reset = await api(editor).post('/reset');
    expect(reset.status).toBe(200);
    expect(reset.body.isDefault).toBe(true);
    expect(reset.body.settings.gscTag).toBe(GOOGLE_SITE_VERIFICATION);
    const page = await home();
    expect(page.text).toContain('google-site-verification');
    expect(page.text).not.toContain('G-ABCD123456');
  });

  it('answers every call about the settings with the same shape', async () => {
    const saved = await api(editor).save(fields({ ga4Id: 'G-ABCD123456', ga4Enabled: true }));
    const read = await api(editor).get();
    expect(Object.keys(saved.body).sort()).toEqual(Object.keys(read.body).sort());
    expect(Array.isArray(saved.body.revisions)).toBe(true);
    expect(Array.isArray(saved.body.problems)).toBe(true);
  });
});

// --- Where the tags go, and where they do not ------------------------------

describe('the public site only', () => {
  it('leaves a draft preview alone', async () => {
    await api(editor).save(fields({ ga4Id: 'G-ABCD123456', ga4Enabled: true }));

    const draft = await request(app)
      .post('/api/blog-admin/posts')
      .set(editor)
      .send({ title: 'Pricing a class', contentHtml: '<p>Body text here.</p>' });
    expect(draft.status).toBe(201);
    const link = await request(app).post(`/api/blog-admin/posts/${draft.body.post.id}/preview`).set(editor);
    const page = await request(app).get(new URL(link.body.url).pathname);

    expect(page.status).toBe(200);
    expect(page.text).toContain('This is a draft and not public.');
    expect(page.text).not.toContain('googletagmanager.com');
    expect(page.text).not.toContain('google-site-verification');
  });

  it('opens the security policy only while something is loading', async () => {
    const before = (await home()).headers['content-security-policy']!;
    expect(before).not.toContain('googletagmanager.com');

    await api(editor).save(fields({ ga4Id: 'G-ABCD123456', ga4Enabled: true }));
    const after = (await home()).headers['content-security-policy']!;
    expect(after).toContain('script-src');
    expect(after).toContain('https://www.googletagmanager.com');
    expect(after).toContain('https://*.google-analytics.com');

    await api(editor).post('/reset');
    expect((await home()).headers['content-security-policy']).toBe(before);
  });

  it('allows the domains an admin listed for the custom code', async () => {
    await api(admin).save(
      fields({ headHtml: '<script src="https://static.hotjar.com/c/x.js"></script>', extraDomains: ['static.hotjar.com'] }),
    );
    expect((await home()).headers['content-security-policy']).toContain('https://static.hotjar.com');
  });
});

// --- The pieces, without a database ----------------------------------------

describe('reading stored settings', () => {
  it('falls back to the defaults rather than throwing', () => {
    expect(parseTracking('not json')).toEqual(DEFAULT_TRACKING);
    expect(parseTracking('[]')).toEqual(DEFAULT_TRACKING);
    // An unknown shape: every field that is missing or the wrong type takes
    // its default, so a row from an older version still renders a page.
    const partial = parseTracking('{"ga4Id":"G-X","ga4Enabled":"yes","extraDomains":[1,"a.test"]}');
    expect(partial.ga4Id).toBe('G-X');
    expect(partial.ga4Enabled).toBe(false);
    expect(partial.extraDomains).toEqual(['a.test']);
    // Not the default token: a saved row that cleared it really cleared it.
    expect(partial.gscTag).toBe('');
  });

  it('tidies a paste', () => {
    const s = normalizeTracking(
      fields({
        ga4Id: ' g-abcd123456 ',
        gtmId: 'gtm-abcd12',
        extraDomains: ['https://A.test/path', 'a.test', ' b.test '],
      }),
    );
    expect(s.ga4Id).toBe('G-ABCD123456');
    expect(s.gtmId).toBe('GTM-ABCD12');
    expect(s.extraDomains).toEqual(['a.test', 'b.test']);
  });

  it('knows when a verification tag is being given up', () => {
    const on = fields();
    expect(verificationLost(on, on)).toBe(false);
    expect(verificationLost(on, fields({ gscEnabled: false }))).toBe(true);
    expect(verificationLost(on, fields({ gscTag: 'other' }))).toBe(true);
    // Nothing to lose: it was not being served in the first place.
    expect(verificationLost(fields({ gscEnabled: false }), fields({ gscTag: 'other' }))).toBe(false);
  });

  it('warns about the mistakes it does not refuse', () => {
    const unclosed = checkTracking(fields({ headHtml: '<script src="https://a.test/x.js">' }));
    expect(unclosed.problems.map((p) => p.message).join(' ')).toContain('never closed');
    expect(unclosed.problems.map((p) => p.message).join(' ')).toContain('a.test');
    expect(unclosed.problems.every((p) => p.severity === 'warning')).toBe(true);

    const doubled = checkTracking(fields({ ga4Enabled: true, ga4Id: 'G-ABCD123456', headHtml: 'gtag("x")' }));
    expect(doubled.problems.map((p) => p.message).join(' ')).toContain('already load');

    expect(checkTracking(fields({ extraDomains: ['not a domain'] })).problems[0]!.severity).toBe('error');

    // Consent holds back the switches, not opaque HTML somebody pasted.
    const gated = checkTracking(fields({ consent: 'REQUIRED', headHtml: '<!-- a pixel -->' }));
    expect(gated.problems.map((p) => p.message).join(' ')).toContain('not held back by consent');
  });
});

describe('what reaches the page', () => {
  it('is nothing at all when the page is not public', () => {
    setTrackingForTests({ ga4Id: 'G-ABCD123456', ga4Enabled: true });
    expect(siteTracking(false)).toEqual({ head: '', bodyStart: '', bodyEnd: '' });
    const shell = renderSiteShell({ headTags: '', css: '', body: '', tracking: false });
    expect(shell).not.toContain('googletagmanager');
    expect(shell).not.toContain('google-site-verification');
  });

  it('re-checks the IDs it is about to write into a script', () => {
    // A row edited straight in the database, bypassing the API's validation.
    setTrackingForTests({ ga4Id: 'G-X");alert(1);//', ga4Enabled: true });
    const tags = siteTracking();
    expect(tags.head).not.toContain('alert(1)');
    expect(tags.head).not.toContain('gtag/js');
  });

  it('adds the no-script fallback for Tag Manager, but not behind a consent gate', () => {
    setTrackingForTests({ gtmId: 'GTM-ABCD12', gtmEnabled: true });
    expect(siteTracking().bodyStart).toContain('<noscript><iframe src="https://www.googletagmanager.com/ns.html');

    setTrackingForTests({ gtmId: 'GTM-ABCD12', gtmEnabled: true, consent: 'REQUIRED' });
    const gated = siteTracking();
    expect(gated.bodyStart).toBe('');
    expect(gated.bodyEnd).toContain('id="siteConsent"');
  });

  it('loads nothing until a visitor accepts, when consent is required', () => {
    setTrackingForTests({ ga4Id: 'G-ABCD123456', ga4Enabled: true, consent: 'REQUIRED' });
    const tags = siteTracking();
    // The loader is defined but not called: `load()` runs from the stored
    // choice or from the banner, never on arrival.
    expect(tags.head).toContain('gtag("consent"');
    expect(tags.head).not.toContain('}load()}');
    expect(tags.head).toContain('globalPrivacyControl');
    expect(tags.bodyEnd).toContain('Accept');

    setTrackingForTests({ ga4Id: 'G-ABCD123456', ga4Enabled: true });
    const open = siteTracking();
    expect(open.head).toContain('}load()}');
    expect(open.bodyEnd).toBe('');
  });

  it('puts the custom code where the admin was told it would go', () => {
    setTrackingForTests({ headHtml: '<!--H-->', bodyStartHtml: '<!--S-->', bodyEndHtml: '<!--E-->' });
    const tags = siteTracking();
    expect(tags.head.endsWith('<!--H-->')).toBe(true);
    expect(tags.bodyStart).toBe('<!--S-->');
    expect(tags.bodyEnd).toBe('<!--E-->');
  });
});

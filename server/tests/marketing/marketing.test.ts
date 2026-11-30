import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { resetDb } from '../helpers/fixtures';
import { signUpStudio } from '../helpers/api';
import { resetRateLimits } from '../../src/middleware/rate-limit';
import { ALL_PAGES, JUST_SHIPPED } from '../../src/modules/marketing/content';
import { escapeHtml } from '../../src/modules/marketing/render';
import { GENERAL, VERTICALS } from '../../src/modules/marketing/verticals';
import { LEGAL } from '../../src/modules/marketing/legal';

/**
 * The marketing site.
 *
 * Two things are being protected here. First, technical SEO — a landing page
 * with a missing canonical or a duplicated title is invisible, and nothing
 * about the product matters if nobody arrives. Second, honesty: the copy must
 * never describe a feature that does not ship, because a trial that starts on
 * a false promise churns in week one.
 */

const app = createApp();

beforeAll(async () => {
  await prisma.$connect();
});
afterAll(async () => {
  await prisma.$disconnect();
});
beforeEach(async () => {
  await resetDb();
  resetRateLimits();
});

describe('pages', () => {
  it('serves the home page as real HTML', async () => {
    const res = await request(app).get('/');

    expect(res.status).toBe(200);
    expect(res.type).toBe('text/html');
    expect(res.text).toContain('<h1>Booking software built around what you actually own');
    // Content in the first response, not an empty div for a bundle to fill.
    expect(res.text).toContain('whatever you own, that is the number');
  });

  /**
   * The home page stopped being the pottery page on 2026-09-10. Pottery did
   * not lose anything — the copy moved to /for/pottery word for word — and
   * this asserts that, because the one way to get a multi-vertical site wrong
   * is to dilute the page that already converts.
   */
  it('keeps the pottery pitch intact at its own URL', async () => {
    const res = await request(app).get('/for/pottery');

    expect(res.status).toBe(200);
    expect(res.text).toContain('<h1>Booking software built for pottery studios');
    expect(res.text).toContain('Eight wheels means eight students');
  });

  it('gives every trade a landing page in its own nouns', async () => {
    for (const vertical of VERTICALS) {
      const res = await request(app).get(`/${vertical.slug}`);

      expect(res.status, vertical.slug).toBe(200);
      // The designed landing template, not the document one the guides use.
      // The class list is asserted whole: `hero-inner` on its own also matches
      // the stylesheet, so a landing template that stopped emitting the hero
      // would still pass on the CSS rule that styles it.
      expect(res.text, vertical.slug).toContain('class="container hero-inner"');
      // The capacity claim is the whole argument of the page.
      expect(res.text, vertical.slug).toContain(vertical.capacity.label);
      // And every page can reach the others.
      expect(res.text, vertical.slug).toContain('id="verticals"');
    }
  });

  it('serves every declared page', async () => {
    for (const page of ALL_PAGES) {
      const res = await request(app).get(`/${page.slug}`);
      expect(res.status, `page /${page.slug}`).toBe(200);
      // Escaped, because the h1 is escaped on the way out and `paint & sip`
      // reaches the page as `paint &amp; sip`. Comparing the raw string would
      // fail every page whose title contains an ampersand while the page is
      // in fact correct — and, worse, would pass a page that emitted the raw
      // `&`, which is the actual bug worth catching here.
      expect(res.text, `page /${page.slug}`).toContain(escapeHtml(page.h1));
    }
  });

  it('404s an unknown path rather than answering 200 for everything', async () => {
    // A site that returns 200 for any URL teaches a crawler that none of its
    // URLs are meaningful.
    const res = await request(app).get('/not-a-real-page');
    expect(res.status).toBe(404);
  });

  describe('the 404 page', () => {
    // What a browser sends when somebody follows a link.
    const BROWSER = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

    it('shows a browser a page in the site design, not raw JSON', async () => {
      const res = await request(app).get('/not-a-real-page').set('Accept', BROWSER);

      expect(res.status).toBe(404);
      expect(res.type).toBe('text/html');
      expect(res.text).toContain('This page does not exist.');
      expect(res.text).toContain('class="site-header"');
      expect(res.text).toContain('class="site-footer"');
      // A dead URL must not be filed by a crawler, or point one anywhere.
      expect(res.text).toContain('<meta name="robots" content="noindex, follow">');
      expect(res.text).not.toContain('rel="canonical"');
      expect(res.text).not.toContain('Route not found');
    });

    it('tells a customer which link is dead, under /public/', async () => {
      const res = await request(app)
        .get('/public/bookings/not-a-real-token/manage')
        .set('Accept', BROWSER);

      expect(res.status).toBe(404);
      expect(res.type).toBe('text/html');
      expect(res.text).toContain('This link does not work.');
      expect(res.text).toContain('Booking not found.');
    });

    it('keeps JSON for fetch(), API clients and the API itself', async () => {
      // fetch() sends */*; the booking page's own requests must still parse.
      const fetchLike = await request(app).get('/not-a-real-page').set('Accept', '*/*');
      expect(fetchLike.type).toBe('application/json');
      expect(fetchLike.body.error.message).toContain('Route not found');

      // Nothing under /api gets a page, whatever it says it accepts.
      const api = await request(app).get('/api/not-a-route').set('Accept', BROWSER);
      expect(api.status).toBe(404);
      expect(api.type).toBe('application/json');

      // Only page loads: a POST to a dead URL is never answered with HTML.
      const post = await request(app).post('/not-a-real-page').set('Accept', BROWSER);
      expect(post.status).toBe(404);
      expect(post.type).toBe('application/json');
    });
  });

  it('does not shadow the API or the booking pages', async () => {
    // The marketing router owns the root and matches two path segments, so
    // this is the regression worth guarding.
    const studio = await signUpStudio(app);

    const api = await request(app)
      .get(`${studio.base}/services`)
      .set(studio.headers);
    expect(api.status).toBe(200);

    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);

    const unknownStudio = await request(app).get('/public/no-such-studio');
    expect(unknownStudio.status).toBe(404);
  });
});

describe('support', () => {
  it('serves /support with the real contact details', async () => {
    const res = await request(app).get('/support');

    expect(res.status).toBe(200);
    expect(res.text).toContain('class="site-header"');
    // The same email, phone and address as the legal pages, from one place.
    expect(res.text).toContain(`mailto:${LEGAL.supportEmail}`);
    expect(res.text).toContain('href="tel:+16199206864"');
    expect(res.text).toContain(escapeHtml(LEGAL.address));
    expect(res.text).toContain('Monday to Thursday');
  });

  it('sends a customer with a booking to the business, not to us', async () => {
    // Terms section 5: bookings, prices and refunds belong to the business.
    const res = await request(app).get('/support');

    expect(res.text).toContain('I booked with a business');
    expect(res.text).toContain('cannot change, cancel or refund a business');
  });

  it('carries the Google Search Console verification tag on the home page', async () => {
    // Search Console re-checks this tag; losing it un-verifies bookaihub.com.
    const res = await request(app).get('/');
    expect(res.text).toContain(
      '<meta name="google-site-verification" content="u5s5jwdFQeDw6atOWF86H8oYE5OwG9qf0XiAaKqu2QM">',
    );
  });

  it('names JLK Creative LLC as the operator on /support, /terms, /privacy and in the footer', async () => {
    for (const path of ['/support', '/terms', '/privacy', '/']) {
      const res = await request(app).get(path);
      expect(res.status, path).toBe(200);
      expect(res.text, path).toContain('BookAIHub is a service operated by JLK Creative LLC.');
      expect(res.text, path).not.toMatch(/BookAIHub,? Inc/i);
    }
    const terms = await request(app).get('/terms');
    expect(terms.text).toContain('These Terms are between you and JLK Creative LLC, which operates the BookAIHub service.');
    const privacy = await request(app).get('/privacy');
    expect(privacy.text).toContain('JLK Creative LLC operates the BookAIHub service.');
  });

  it('marks up its answers and how to reach us', async () => {
    const res = await request(app).get('/support');

    expect(res.text).toContain('"@type":"FAQPage"');
    expect(res.text).toContain('"@type":"ContactPoint"');
    expect(res.text).toContain(`"email":"${LEGAL.supportEmail}"`);
  });

  it('is linked from every page footer and listed in the sitemap', async () => {
    for (const path of ['/', '/pricing', '/terms']) {
      const res = await request(app).get(path);
      expect(res.text, path).toContain('<a href="/support">Support</a>');
    }

    const sitemap = await request(app).get('/sitemap.xml');
    expect(sitemap.text).toMatch(/<loc>[^<]*\/support<\/loc>/);
  });
});

describe('the way in', () => {
  /**
   * Every "Sign in" and "Start free" link points at /app, so this redirect is
   * the entire self-serve funnel. It was hardcoded to localhost:5173 and
   * shipped that way to staging, where it sent visitors to their own machine
   * and broke nothing any health check could see.
   */
  it('sends people to the dashboard, wherever that is', async () => {
    const { config } = await import('../../src/config');

    const res = await request(app).get('/app');

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(config.APP_URL);
    // The bug: a literal that ignores configuration entirely.
    expect(res.headers.location).not.toBe('http://localhost:5173');
  });

  it('carries the signup flag through', async () => {
    const { config } = await import('../../src/config');

    const res = await request(app).get('/app?signup=1');

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${config.APP_URL}?signup=1`);
  });
});

describe('technical SEO', () => {
  it('gives every page a unique title and description', async () => {
    // Duplicated metadata is one of the few things that reliably suppresses a
    // whole set of pages.
    const titles = new Set<string>();
    const descriptions = new Set<string>();

    for (const page of ALL_PAGES) {
      expect(page.title.length, page.slug).toBeGreaterThan(15);
      // Google truncates beyond roughly 155 characters.
      expect(page.description.length, page.slug).toBeLessThanOrEqual(165);

      titles.add(page.title);
      descriptions.add(page.description);
    }

    expect(titles.size).toBe(ALL_PAGES.length);
    expect(descriptions.size).toBe(ALL_PAGES.length);
  });

  it('emits a canonical URL on every page', async () => {
    for (const page of ALL_PAGES) {
      const res = await request(app).get(`/${page.slug}`);
      expect(res.text, page.slug).toContain('rel="canonical"');
    }
  });

  /**
   * The canonical must name THIS page.
   *
   * renderLanding built its canonical from PUBLIC_URL alone, which was right
   * while it rendered one page and became a self-inflicted deindexing the
   * moment ten more used it: every trade page would have pointed at the home
   * page and asked to be dropped. Asserting containment of the slug is what
   * makes that regression impossible to reintroduce quietly.
   */
  it('points each canonical at its own URL, not the site root', async () => {
    for (const page of ALL_PAGES) {
      if (!page.slug) continue;

      const res = await request(app).get(`/${page.slug}`);
      const canonical = /<link rel="canonical" href="([^"]+)"/.exec(res.text)?.[1];

      expect(canonical, page.slug).toBeDefined();
      expect(canonical, page.slug).toContain(`/${page.slug}`);
    }
  });

  it('marks up FAQs so a result can occupy more of the page', async () => {
    const res = await request(app).get('/');

    expect(res.text).toContain('"@type":"FAQPage"');
    expect(res.text).toContain('Do you take a cut of my bookings?');
  });

  it('marks up guides as articles', async () => {
    const res = await request(app).get('/guides/pricing-mobile-pottery-parties');

    expect(res.text).toContain('"@type":"Article"');
    expect(res.text).toContain('datePublished');
  });

  it('emits structured data that is valid JSON and cannot break out', async () => {
    /**
     * The failure this guards is the one already caught on the booking page:
     * a `<` inside a JSON-LD block can close the script element early and
     * turn the rest of the payload into markup.
     *
     * Parsing every block is the meaningful assertion — an escaping mistake
     * either produces invalid JSON or a stray `</script>`, and this catches
     * both without depending on today's copy containing an angle bracket.
     */
    for (const page of ALL_PAGES) {
      const res = await request(app).get(`/${page.slug}`);

      const blocks = [
        ...res.text.matchAll(
          /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
        ),
      ].map((match) => match[1]!);

      for (const block of blocks) {
        expect(() => JSON.parse(block), page.slug).not.toThrow();
        expect(block, page.slug).not.toContain('</script');
      }
    }
  });

  it('publishes a sitemap listing every page', async () => {
    const res = await request(app).get('/sitemap.xml');

    expect(res.status).toBe(200);
    expect(res.type).toContain('xml');

    for (const page of ALL_PAGES) {
      const expected = page.slug ? `/${page.slug}<` : '';
      if (expected) expect(res.text).toContain(expected);
    }
  });

  it('keeps booking-management links out of the index', async () => {
    // The token in that URL is the credential.
    const res = await request(app).get('/robots.txt');

    expect(res.status).toBe(200);
    expect(res.text).toContain('Disallow: /public/bookings/');
    // But a studio's own booking page SHOULD be indexed — it is how their
    // customers find them.
    expect(res.text).toContain('Allow: /public/');
    expect(res.text).toContain('Sitemap:');
  });

  it('needs no JavaScript to show its content', async () => {
    // The visitor is on a phone on mobile data, and the crawler decides
    // whether anyone ever sees this. The page carries the landing page's
    // inline script for its menus, but every word and price is in the HTML,
    // nothing loads from elsewhere, and reveal animations only hide anything
    // once that script has run (`.js .rv`).
    const res = await request(app).get('/pricing');

    expect(res.text).not.toMatch(/<script[^>]+src=/);
    expect(res.text).toContain('.js .rv{opacity:0');
    expect(res.text).not.toMatch(/(^|[}\n])\.rv\{[^}]*opacity:0/);
    expect(res.text).toContain('$39');
    expect(res.text).toContain('Why not a percentage?');
  });
});

describe('honesty of the copy', () => {
  it('sells the Phase 2 features that shipped, and no roadmap', async () => {
    // Waitlists, class packs, make-up credits and piece tracking shipped in
    // 61ce328 and were still listed as "not available yet" three months
    // later. Underselling is a false claim too: the landing page now sells
    // them, on the home page and on every trade page.
    for (const path of ['/', ...VERTICALS.map((vertical) => `/${vertical.slug}`)]) {
      const res = await request(app).get(path);

      for (const item of JUST_SHIPPED) {
        expect(res.text, path).toContain(escapeHtml(item.title));
      }
      expect(res.text, path).not.toContain('Being built next');
      expect(res.text, path).not.toContain('Not available yet');
    }
  });

  it('does not sell Pro with things that do not exist', async () => {
    // There is no public API and no custom-domain support (billing/plan.ts,
    // FEATURE_ENFORCED). Neither may appear as a plan feature anywhere.
    for (const path of ['/', '/pricing', '/for/pottery']) {
      const res = await request(app).get(path);

      expect(res.text, path).not.toMatch(/API access/i);
      expect(res.text, path).not.toMatch(/your own domain/i);
    }
  });

  it('labels the comparison table by column, not with contradictory yes/no text', async () => {
    // The old table read "Yes. Nothing" on the commission row.
    const res = await request(app).get('/');

    expect(res.text).not.toContain('<span class="sr-only">Yes. </span>');
    expect(res.text).not.toContain('<span class="sr-only">No. </span>');
    expect(res.text).toContain('<th scope="col" class="us">');
  });

  it('is fair about what competitors do well', async () => {
    // A page that only attacks is not believable, and a studio that switches
    // on a false promise churns anyway.
    const res = await request(app).get('/alternatives/momence');

    expect(res.text).toContain('What Momence does well');
    expect(res.text).toContain('we would not pretend otherwise');
  });

  it('states the pricing promise on the pricing page', async () => {
    const res = await request(app).get('/pricing');

    expect(res.text).toContain('No commission');
    // The plan cards set the dollar sign as a superscript, as on the home page.
    for (const price of ['39', '89', '189']) {
      expect(res.text).toContain(`<sup>$</sup>${price}<small> /month</small>`);
    }
  });
});

/**
 * Waits for the fire-and-forget page-view write to land.
 *
 * The route records views with `void prisma.marketingEvent...` so a visitor never
 * waits on analytics, which means a test has no promise to await and can only
 * watch for the row. These cases used fixed 250–400ms sleeps, which is a bet that
 * a real insert always completes in that time — and on 2026-08-17 it did not:
 * one failure in an otherwise clean 592-test run, on a machine also running two
 * dev servers, Docker and a browser. The code under test was correct.
 *
 * Same lesson as `tests/gate/sweeps.test.ts`: poll for the condition you actually
 * mean. A test that fails for reasons unrelated to its subject teaches the next
 * person to shrug at a red run.
 *
 * The budget went 5s -> 20s on 2026-08-25, after this timed out again at the
 * tail of a 47-minute run. A generous deadline costs nothing when the write
 * lands — the loop returns the moment it sees the row — and the only thing a
 * short one buys is a faster red on a machine that was busy. If the insert
 * genuinely never happens this still fails, twenty seconds later.
 */
async function eventually<T>(
  read: () => Promise<T | null | undefined>,
  what: string,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${what}.`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('analytics', () => {
  it('counts a page view without storing anything about the person', async () => {
    await request(app).get('/');

    const rows = await eventually(async () => {
      const found = await prisma.marketingEvent.findMany();
      return found.length > 0 ? found : null;
    }, 'the page view to be recorded');

    expect(rows).toHaveLength(1);
    expect(rows[0]!.path).toBe('/');
    expect(rows[0]!.views).toBe(1);

    // No cookie was set, and nothing identifies a visitor.
    const res = await request(app).get('/');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('increments rather than inserting a row per view', async () => {
    // The reason referrerHost and source are '' and not NULL: Postgres treats
    // NULLs as distinct in a unique index, so nullable columns here would make
    // every direct visit its own row.
    for (let i = 0; i < 4; i++) await request(app).get('/pricing');

    // Waits for the fourth increment, not merely for the row to appear —
    // otherwise the poll can win after the first view and assert views === 1.
    const rows = await eventually(async () => {
      const found = await prisma.marketingEvent.findMany({
        where: { path: '/pricing' },
      });
      return found[0]?.views === 4 ? found : null;
    }, 'all four views to be counted');

    expect(rows).toHaveLength(1);
    expect(rows[0]!.views).toBe(4);
  });

  it('records only the referrer host, never the full URL', async () => {
    // A full referrer can carry a search query or a private page title.
    await request(app)
      .get('/')
      .set('referer', 'https://www.google.com/search?q=secret+personal+thing');

    const row = await eventually(
      () => prisma.marketingEvent.findFirst({}),
      'the referrer to be recorded',
    );

    expect(row.referrerHost).toBe('www.google.com');
    expect(JSON.stringify(row)).not.toContain('secret');
  });

  it('attributes a signup to the page that introduced them', async () => {
    const res = await request(app).post('/api/auth/register').send({
      email: 'mira@wildflower.test',
      password: 'thrown-bowl-glaze-77',
      name: 'Mira Chen',
      organizationName: 'Wildflower Ceramics',
      signupSource: 'google',
      signupReferrer: 'www.google.com',
      signupLanding: '/guides/pricing-mobile-pottery-parties',
    });

    expect(res.status).toBe(201);

    const org = await prisma.organization.findUniqueOrThrow({
      where: { id: res.body.organization.id },
    });
    expect(org.signupSource).toBe('google');
    expect(org.signupLanding).toBe('/guides/pricing-mobile-pottery-parties');
  });

  it('never lets a broken attribution value block a signup', async () => {
    // It is a hint for our own reporting. Nothing depends on it.
    const res = await request(app).post('/api/auth/register').send({
      email: 'someone@studio.test',
      password: 'thrown-bowl-glaze-77',
      name: 'Someone',
      organizationName: 'Some Studio',
      signupSource: 'x'.repeat(500),
    });

    // Rejected by validation rather than accepted silently, and the message
    // points at the field.
    expect(res.status).toBe(422);
    expect(res.body.error.details[0].field).toBe('signupSource');
  });

  it('reports which pages brought people in', async () => {
    const studio = await signUpStudio(app);

    await request(app).get('/');
    await request(app).get('/pricing');
    await request(app).get('/pricing');

    // Both pages must be counted before the report is asked for, or the
    // assertion below races the writes rather than testing the report.
    await eventually(async () => {
      const rows = await prisma.marketingEvent.findMany();
      const pricing = rows.find((r) => r.path === '/pricing');
      const home = rows.find((r) => r.path === '/');
      return pricing?.views === 2 && home ? rows : null;
    }, 'both page views to be counted');

    const res = await request(app)
      .get(`${studio.base}/traffic`)
      .set(studio.headers);

    expect(res.status).toBe(200);
    const pricing = res.body.pages.find(
      (p: { path: string }) => p.path === '/pricing',
    );
    expect(pricing.views).toBe(2);
  });
});

describe('classes on the plan cards', () => {
  it('shows the class limit on the pricing page and the home page', async () => {
    for (const path of ['/pricing', '/']) {
      const res = await request(app).get(path);
      expect(res.text, path).toContain('1 class at a time');
      expect(res.text, path).toContain('Unlimited classes');
      expect(res.text, path).toContain('Unlimited events');
    }
  });
});

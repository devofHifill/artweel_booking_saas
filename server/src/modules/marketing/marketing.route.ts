import { Router } from 'express';
import { config } from '../../config';
import { asyncHandler } from '../../lib/async-handler';
import { rateLimit } from '../../middleware/rate-limit';
import { ALL_PAGES, type Page } from './content';
import { VERTICAL_BY_SLUG } from './verticals';
import { renderSitemap } from './render';
import { readSiteFile, sitemapExclusions } from './site-files';
import { recordView } from './analytics';
import { prisma } from '../../lib/prisma';
import { blogSitemap } from '../blog/blog.wiring';
import { FAVICON_HREF } from './brand-logo';
import { renderDocumentPage, renderLanding, renderSupportPage } from './landing';
import { LEGAL_PAGES } from './legal';
import { SUPPORT } from './support';

export const marketingRouter = Router();

const readLimit = rateLimit({ windowMs: 60_000, max: 240, name: 'marketing' });

// The legal pages are added here rather than to ALL_PAGES: legal.ts imports
// BRAND from content.ts, so content.ts importing it back would be a cycle.
// /support is listed for the sitemap but has a route of its own below.
const SITE_PAGES: Page[] = [...ALL_PAGES, ...LEGAL_PAGES, SUPPORT];

const BY_SLUG = new Map<string, Page>(SITE_PAGES.map((page) => [page.slug, page]));

// --- Machine-readable ------------------------------------------------------

/*
  robots.txt and llms.txt are served from the database when somebody has
  edited them in the dashboard, and from the built-in defaults otherwise, so a
  crawl rule is a save rather than a deploy. See marketing/site-files.ts.
*/
marketingRouter.get(
  '/robots.txt',
  asyncHandler(async (_req, res) => {
    const { content } = await readSiteFile('ROBOTS');
    res.type('text/plain').send(content);
  }),
);

/**
 * A proposed convention: a Markdown map of the site for language models.
 * Nothing guarantees any tool reads it. Served from the generated draft until
 * somebody edits it, so it stays current on its own rather than going stale
 * the day it is written.
 */
marketingRouter.get(
  '/llms.txt',
  asyncHandler(async (_req, res) => {
    const { content } = await readSiteFile('LLMS');
    res.type('text/plain; charset=utf-8').send(content);
  }),
);

marketingRouter.get(
  '/sitemap.xml',
  asyncHandler(async (_req, res) => {
    const [extra, exclude] = await Promise.all([blogSitemap(), sitemapExclusions()]);
    res.type('application/xml').send(renderSitemap(SITE_PAGES, extra, exclude));
  }),
);

/**
 * The brand mark as a real file, for places that need a URL rather than the
 * inline data: favicon — the publisher logo in the blog's structured data.
 */
const LOGO_SVG = decodeURIComponent(FAVICON_HREF.slice(FAVICON_HREF.indexOf(',') + 1));
marketingRouter.get('/logo.svg', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=86400');
  res.type('image/svg+xml').send(LOGO_SVG);
});

/**
 * The dashboard, which lives somewhere else.
 *
 * Every "Sign in" and "Start free" link on the marketing site points at /app,
 * so this redirect IS the signup funnel. It sends people to APP_URL — the Vite
 * port in development, the dashboard hostname in production.
 *
 * This was hardcoded to `http://localhost:5173` until 2026-08-14, written when
 * the plan was for nginx to serve the built client from this same origin. The
 * deploy later moved to Traefik with a separate `app.` hostname and no host
 * nginx, which left a development fallback serving as production behaviour:
 * staging sent every visitor who clicked "Sign in" to their own machine. It
 * broke nothing that a health check, a smoke test or a log line could see.
 */
marketingRouter.get(
  '/app',
  asyncHandler(async (req, res) => {
    const query = req.originalUrl.includes('?')
      ? req.originalUrl.slice(req.originalUrl.indexOf('?'))
      : '';
    res.redirect(302, `${config.APP_URL}${query}`);
  }),
);

// --- Pages -----------------------------------------------------------------

marketingRouter.get(
  '/',
  readLimit,
  asyncHandler(async (req, res) => {
    const vertical = VERTICAL_BY_SLUG.get('')!;
    recordView('/', req.get('referer'), String(req.query.utm_source ?? '') || undefined);
    // The home page is a designed landing page rather than the document
    // template the guides and comparisons share, so it renders from its own
    // module — as do the ten /for/<trade> pages, which are the same page
    // arguing the same thing in a different trade's nouns.
    res.type('html').send(renderLanding(vertical.page, vertical));
  }),
);

/** Support: contact details and answers, on a layout of its own. */
marketingRouter.get(
  '/support',
  readLimit,
  asyncHandler(async (req, res) => {
    recordView('/support', req.get('referer'), String(req.query.utm_source ?? '') || undefined);
    res.type('html').send(renderSupportPage());
  }),
);

/** /contact is the common guess for the support page, so send it there. */
marketingRouter.get('/contact', (_req, res) => {
  res.redirect(301, '/support');
});

/**
 * Matched against a KNOWN list of slugs rather than a wildcard lookup.
 *
 * It keeps arbitrary paths from being reflected into a page, and means an
 * unknown URL returns a real 404 — which matters, because a site that answers
 * 200 for every path teaches a crawler that none of its URLs are meaningful.
 */
marketingRouter.get(
  '/:a/:b?',
  readLimit,
  asyncHandler(async (req, res, next) => {
    const slug = [req.params.a, req.params.b].filter(Boolean).join('/');

    /**
     * A trade page gets the designed landing template, not the document one.
     *
     * Checked BEFORE `BY_SLUG` because a vertical's page is in both maps: it
     * belongs in ALL_PAGES so the sitemap lists it, and it belongs here so it
     * renders as a landing page rather than as an article.
     */
    const vertical = slug ? VERTICAL_BY_SLUG.get(slug) : undefined;
    if (vertical) {
      recordView(
        `/${slug}`,
        req.get('referer'),
        String(req.query.utm_source ?? '') || undefined,
      );
      res.type('html').send(renderLanding(vertical.page, vertical));
      return;
    }

    const page = BY_SLUG.get(slug);

    // Not ours — hand it to whatever is mounted after (public pages, API).
    if (!page) {
      next();
      return;
    }

    recordView(
      `/${slug}`,
      req.get('referer'),
      String(req.query.utm_source ?? '') || undefined,
    );

    res.type('html').send(renderDocumentPage(page));
  }),
);

/**
 * Read-only traffic summary.
 *
 * Deliberately unauthenticated-free: mounted under the org-scoped router so
 * only a signed-in studio owner can see it. It answers one question — which
 * pages bring people in.
 */
export async function getTrafficSummary(days = 30) {
  const since = new Date(Date.now() - days * 86_400_000)
    .toISOString()
    .slice(0, 10);

  const rows = await prisma.marketingEvent.groupBy({
    by: ['path'],
    where: { day: { gte: since } },
    _sum: { views: true },
    orderBy: { _sum: { views: 'desc' } },
    take: 25,
  });

  const referrers = await prisma.marketingEvent.groupBy({
    by: ['referrerHost'],
    where: { day: { gte: since }, referrerHost: { not: '' } },
    _sum: { views: true },
    orderBy: { _sum: { views: 'desc' } },
    take: 15,
  });

  /**
   * The number that actually matters: which landing page produced a signup.
   * Page views are a proxy; this is the outcome.
   */
  const signups = await prisma.organization.groupBy({
    by: ['signupLanding'],
    where: { createdAt: { gte: new Date(Date.now() - days * 86_400_000) } },
    _count: { _all: true },
  });

  return {
    days,
    pages: rows.map((row) => ({ path: row.path, views: row._sum.views ?? 0 })),
    referrers: referrers.map((row) => ({
      host: row.referrerHost,
      views: row._sum.views ?? 0,
    })),
    signupsByLanding: signups.map((row) => ({
      landing: row.signupLanding ?? 'direct',
      signups: row._count._all,
    })),
  };
}

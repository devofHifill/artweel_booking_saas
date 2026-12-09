import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import { logger, requestLogger } from './lib/logger';
import { healthRouter } from './modules/health/health.route';
import { authRouter } from './modules/auth/auth.route';
import { organizationRouter } from './modules/organizations/organization.route';
import { orgScopedRouter } from './routes/org-scoped';
import { platformRouter } from './modules/platform/platform.route';
import { publicRouter } from './modules/public/public.route';
import { allowEmbedding, embedRouter } from './modules/public/embed';
import { mediaPublic } from './modules/media/media.route';
import { webhookRouter } from './modules/payments/webhook.route';
import { marketingRouter } from './modules/marketing/marketing.route';
import { siteFilesRouter } from './modules/marketing/site-files.route';
import { trackingRouter } from './modules/marketing/tracking.route';
import {
  trackingConnectSrc,
  trackingFrameSrc,
  trackingScriptSrc,
} from './modules/marketing/tracking';
import {
  blogAccessRouter,
  blogAdminRouter,
  blogPreviewRouter,
  blogPublicRouter,
} from './modules/blog/blog.wiring';
import { inboundRouter } from './modules/notifications/inbound.route';
import {
  calendarCallbackRouter,
  calendarWebhookRouter,
} from './modules/calendar/calendar.route';
import { notFound } from './middleware/not-found';
import { errorHandler } from './middleware/error-handler';

/**
 * Builds the Express app. Deliberately does NOT call listen() — that is
 * server.ts's job. Keeping "build" separate from "start" means tests can
 * import a fully-wired app without opening a network port.
 *
 * `trust proxy` is on because the app sits behind nginx in every deployed
 * environment; without it req.ip is the proxy's address, which makes rate
 * limiting and session audit records useless.
 */
export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  // The booking page inlines its own CSS and JS to ship in one request, so
  // the default CSP (which forbids inline anything) has to be relaxed for it.
  // The only third party is Google Fonts' stylesheet for the landing page.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          /*
            The three functions read the tracking settings
            (marketing/tracking.ts) on every response, so turning GA4 or Tag
            Manager on in the dashboard also opens the policy they need — and
            turning it off closes it again, with no deploy either way. Each
            returns `'self'`, which is already in the list and therefore a
            no-op, while there is nothing to allow: with tracking off the
            header is byte-identical to the one this app sent before the
            setting existed.
          */
          scriptSrc: ["'self'", "'unsafe-inline'", () => trackingScriptSrc()],
          // The landing page's typefaces. The stylesheet comes from Google
          // Fonts; the font files themselves are already allowed by helmet's
          // default font-src ('self' https: data:).
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          imgSrc: ["'self'", 'data:', 'https:'],
          connectSrc: ["'self'", () => trackingConnectSrc()],
          // Blog posts may embed YouTube (blog/core/sanitize.ts allows
          // nothing else). Without this, frame-src falls back to 'self'.
          frameSrc: [
            "'self'",
            'https://www.youtube-nocookie.com',
            'https://www.youtube.com',
            () => trackingFrameSrc(),
          ],
          frameAncestors: ["'self'"],
        },
      },
    }),
  );
  app.use(cors());
  // Gzip text responses. Neither Traefik box compresses, and the landing and
  // blog pages inline ~140 KB of CSS and JS: 182 KB a post becomes ~44 KB.
  // Images are already compressed and the default filter skips them.
  app.use(compression());

  /**
   * Webhooks are mounted BEFORE the JSON parser, deliberately.
   *
   * Stripe signs the exact bytes it sent. Once express.json has parsed and the
   * body has been re-serialised, the signature cannot verify — and the failure
   * looks like a bad secret rather than a middleware ordering mistake, which
   * is a genuinely expensive afternoon. This router uses express.raw instead.
   */
  app.use('/webhooks', webhookRouter);
  // Twilio posts form-encoded, not JSON, and brings its own parser.
  app.use('/webhooks', inboundRouter);
  // Google pushes carry no body; nothing to parse.
  app.use('/webhooks', calendarWebhookRouter);

  // 100kb is generous for JSON here and keeps a hostile body from becoming a
  // memory problem before validation ever runs.
  app.use(express.json({ limit: '100kb' }));
  app.use(requestLogger(logger));

  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  // Google redirects the instructor's browser here after consent, so it
  // cannot be behind authentication — the state parameter carries identity.
  app.use('/api/calendar', calendarCallbackRouter);
  app.use('/api/organizations', organizationRouter);
  // Everything a studio owns. Authentication and membership are enforced once,
  // inside this router, so no child module can forget them.
  app.use('/api/organizations/:organizationId', orgScopedRouter);
  /**
   * BookAIHub's own operator surface, mounted deliberately OUTSIDE the two
   * organization routers above so that nothing here inherits `withOrganization`.
   * These routes act on platform data and have no tenant to scope to; the
   * capability that does reach inside one studio is a support session, and that
   * keeps the choke point. Answers 404 to everyone without a live grant.
   */
  app.use('/api/platform/blog-access', blogAccessRouter);
  app.use('/api/platform', platformRouter);
  app.use('/api/blog-admin', blogAdminRouter);
  // robots.txt, llms.txt and the sitemap's exclusions: same people as the blog
  // editor, editors only. See marketing/site-files.route.ts.
  app.use('/api/site-files', siteFilesRouter);
  // The analytics IDs and the Search Console tag. Blog editors, except the
  // custom code boxes, which are a platform admin's. See tracking.route.ts.
  app.use('/api/site-tracking', trackingRouter);
  // Unauthenticated, rate limited, and the only surface a stranger can reach.
  /**
   * The booking page, and the only thing in this app that may be framed.
   *
   * `allowEmbedding` runs before the router rather than inside it, so every
   * public route inherits it and a new one cannot be added that forgets. The
   * dashboard, the API and the marketing site all keep helmet's default
   * refusal — see the comment on `allowEmbedding` for why that separation is
   * load-bearing rather than tidiness.
   */
  // Uploaded photos (FB-11). Before the booking pages, whose `/:slug` would
  // otherwise claim `_media`; no slug can start with `_`, so they never meet.
  app.use('/public/_media', mediaPublic);
  app.use('/public', allowEmbedding, publicRouter);

  // The widget loader. Served from the root because a studio pastes an
  // absolute URL into their own site.
  app.use(embedRouter);

  /* ------------------------------------------------------------------ *
   * TEMPORARY — product demos at /demo.
   *
   * Static prototypes (plain HTML/CSS/JS, no server involvement) served so
   * they can be shown from this host. They share nothing with the app: no
   * database, no session, no API. Nothing else imports this.
   *
   * TO REMOVE: delete this block, the `Demo` links in
   * modules/marketing/landing.ts (header, mobile menu, FAQ help card,
   * closing call to action, document page heads), the
   * `COPY demos ./demos` line in the Dockerfile, and the server/demos
   * directory. Nothing else references them.
   *
   * __dirname resolves to src/ in development and dist/ in the image, and
   * demos/ sits beside both, hence the '..'.
   * ------------------------------------------------------------------ */
  app.use(
    '/demo',
    express.static(path.join(__dirname, '..', 'demos'), {
      extensions: ['html'],
      maxAge: '1h',
    }),
  );

  /**
   * The marketing site sits at the root and is mounted LAST.
   *
   * Its slug matcher calls next() for anything it does not own, but mounting
   * it after the API and the booking pages means it can never shadow them
   * even if a future page slug collides.
   */
  // The blog, before the marketing site: /blog/* is all its own, and
  // anything it does not have falls through to the same 404 page.
  app.use(blogPreviewRouter);
  app.use(blogPublicRouter);
  app.use(marketingRouter);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

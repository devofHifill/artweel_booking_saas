import { config } from '../../config';
import { prisma } from '../../lib/prisma';
import { BRAND } from '../marketing/content';
import { renderSiteShell, trialCtaHtml } from '../marketing/landing';
import { recordView } from '../marketing/analytics';
import { prismaBlogStore } from './adapters/prisma';
import { createBlogPublicRouter } from './core/public.router';
import { blogSitemapEntries } from './core/feed';
import type { BlogConfig } from './core/types';

/**
 * BookAIHub's wiring of the portable blog (BLOG-PLAN.md).
 *
 * This is the ONLY blog file that knows it is in BookAIHub. Porting the blog
 * to another platform means copying core/ and an adapter, then writing this
 * file again for that platform: its URL, its layout, its tokens, its calls to
 * action.
 */

/** BookAIHub's design tokens → the blog's variables, plus the CTA box. */
const HOST_CSS = `
.blog{
  --blog-ink:var(--ink);--blog-body:var(--body);--blog-muted:var(--muted);
  --blog-line:var(--line-2);--blog-accent:var(--accent);--blog-accent-ink:var(--accent-ink);
  --blog-accent-soft:var(--accent-soft);--blog-surface:#fff;--blog-soft:#f3f1ec;
  --blog-mono:var(--mono);--blog-radius:22px;--blog-max:1200px
}
.blog-h1{font-family:var(--sans)}
.blog-host-cta{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:20px 32px}
.blog-host-cta h2{margin:0;font-size:clamp(22px,2.2vw,28px);font-weight:600;letter-spacing:-.025em;line-height:1.2;color:var(--ink)}
.blog-host-cta p{margin:8px 0 0;max-width:520px;font-size:16px;line-height:1.55;color:var(--body)}
.blog-host-cta-actions{display:flex;flex-wrap:wrap;gap:10px}
.blog-footer-cta .blog-host-cta{padding:36px 40px;border-radius:28px;background:#fff;box-shadow:0 0 0 1px var(--line),0 24px 48px -32px rgba(14,15,18,.22)}
.blog-prose .blog-host-cta h2{margin:0}
@media(max-width:720px){.blog-footer-cta .blog-host-cta{padding:26px 22px}}
`;

export const blogConfig: BlogConfig = {
  baseUrl: config.PUBLIC_URL.replace(/\/$/, ''),
  basePath: '/blog',
  siteName: BRAND,
  blogTitle: 'The BookAIHub blog',
  blogDescription:
    'Practical writing on running a class, lesson, tour or workshop business: pricing, scheduling, no-shows, equipment and getting booked.',
  locale: 'en-US',
  perPage: 12,
  store: prismaBlogStore(prisma),
  layout: ({ headTags, css, body }) => renderSiteShell({ headTags, css: css + HOST_CSS, body }),
  ctaBlocks: {
    'start-trial': {
      label: 'Start free trial',
      html: () =>
        trialCtaHtml({
          heading: 'Put this into practice',
          text: 'BookAIHub takes bookings, deposits and reminders for you, with 0% commission. Free for 14 days, no card needed.',
        }),
    },
  },
  postFooterCta: () =>
    trialCtaHtml({
      heading: 'Take bookings without the busywork',
      text: 'Classes, private sessions and mobile work in one schedule, capped by the equipment you actually own. Paid straight into your Stripe.',
    }),
  publisher: { name: BRAND, logoUrl: `${config.PUBLIC_URL.replace(/\/$/, '')}/logo.svg` },
  onView: (path, referrer, source) => recordView(path, referrer, source),
};

export const blogPublicRouter = createBlogPublicRouter(blogConfig);

export function blogSitemap(now = new Date()) {
  return blogSitemapEntries(blogConfig, blogConfig.store, now);
}

import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../../config';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/app-error';
import { asyncHandler } from '../../lib/async-handler';
import { authenticateOptional } from '../../middleware/authenticate';
import { requirePlatformAdmin } from '../../middleware/require-platform-admin';
import { notFound } from '../../middleware/not-found';
import { rateLimit } from '../../middleware/rate-limit';
import { validateBody, ValidationError } from '../../middleware/validate';
import { findLiveGrant } from '../platform/platform.service';
import { auditContext, recordPlatformAction, withAudit } from '../platform/audit.service';
import { BRAND } from '../marketing/content';
import { renderSiteShell, trialCtaHtml } from '../marketing/landing';
import { recordView } from '../marketing/analytics';
import { prismaBlogAdminStore, prismaBlogStore } from './adapters/prisma';
import { createBlogPublicRouter } from './core/public.router';
import { createBlogAdminRouter, createBlogPreviewRouter } from './core/admin.router';
import { blogSitemapEntries } from './core/feed';
import type { BlogActor, BlogAdminConfig, BlogConfig } from './core/types';
import { blogImageSrcset, blogSocialImage, blogSocialImageFile, listBlogImages, uploadBlogImage } from './blog.media';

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
  --blog-ink:var(--ink);--blog-body:var(--body);/* The site's --muted (#7d818c) is under 4.5:1 on the cards; the blog's small meta text needs more. */--blog-muted:#676b77;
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
  layout: ({ headTags, css, body, preview }) =>
    renderSiteShell({ headTags, css: css + HOST_CSS, body, tracking: !preview }),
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
  imageSrcset: blogImageSrcset,
  socialImage: blogSocialImage,
  defaultSocialImage: { url: '/blog/_og/default.jpg', width: 1200, height: 630, alt: 'The BookAIHub blog' },
};

/** The public blog, plus the social share images (before `/:slug` would claim them). */
// Committed with the source; the runtime image copies src/, so it resolves from the app root.
let defaultOg: Buffer | null = null;
const defaultOgJpeg = () =>
  (defaultOg ??= readFileSync(path.join(process.cwd(), 'src/modules/blog/assets/blog-og.jpg')));

export const blogPublicRouter = Router()
  .get('/blog/_og/default.jpg', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=86400').type('jpeg').send(defaultOgJpeg());
  })
  .get(
    '/blog/_og/:file',
    asyncHandler(async (req, res, next) => {
      const m = /^([0-9a-f-]{36})\.jpg$/.exec(String(req.params.file));
      const jpeg = m?.[1] ? await blogSocialImageFile(m[1]) : null;
      if (!jpeg) return notFound(req, res, next);
      res.set('Cache-Control', 'public, max-age=31536000, immutable').type('jpeg').send(jpeg);
    }),
  )
  .use(createBlogPublicRouter(blogConfig));

export function blogSitemap(now = new Date()) {
  return blogSitemapEntries(blogConfig, blogConfig.store, now);
}

// --- Admin (Phase 2) ---------------------------------------------------------

/**
 * Who may use the blog editor: platform admins (as EDITOR) and anyone with a
 * live blog_access grant. Checked against the database on every request, like
 * requirePlatformAdmin, so revoking takes effect at once.
 */
export async function resolveBlogActor(userId: string, email: string): Promise<BlogActor | null> {
  if (await findLiveGrant(userId)) return { userId, email, role: 'EDITOR' };
  const grant = await prisma.blogAccess.findFirst({
    where: { userId, revokedAt: null },
    select: { role: true },
  });
  return grant ? { userId, email, role: grant.role } : null;
}

const TARGET_TYPE: Record<string, string> = {
  post: 'blog_post',
  author: 'blog_author',
  category: 'blog_category',
};

export const blogAdminConfig: BlogAdminConfig = {
  store: prismaBlogAdminStore(prisma, {
    // Into the platform audit log, in the same transaction as the change.
    audit: (tx, event) =>
      recordPlatformAction(tx, {
        actorUserId: event.actor.userId,
        actorEmail: event.actor.email,
        action: event.action,
        targetType: TARGET_TYPE[event.action.split('.')[1]!] ?? 'blog',
        targetId: event.targetId,
        metadata: { role: event.actor.role, ...(event.metadata ?? {}) } as object,
      }).then(() => undefined),
  }),
  resolveActor: async (req) => (req.auth ? resolveBlogActor(req.auth.userId, req.auth.email) : null),
  error: (status, code, message, details) =>
    details ? new ValidationError(message, details) : new AppError(message, status, code),
  notFound,
  media: { upload: uploadBlogImage, list: () => listBlogImages() },
  // Derived, not configured: one fewer secret per box. A different label from
  // every other use of JWT_ACCESS_SECRET, so a preview signature can never be
  // replayed as anything else.
  previewSecret: createHmac('sha256', config.JWT_ACCESS_SECRET).update('bookaihub-blog-preview-v1').digest('hex'),
  previewTtlMs: 7 * 24 * 3600 * 1000,
};

/** /api/blog-admin — the editor's API. */
export const blogAdminRouter = Router();
blogAdminRouter.use(
  rateLimit({ windowMs: 60_000, max: 600, name: 'blog-admin' }),
  authenticateOptional,
  createBlogAdminRouter(blogConfig, blogAdminConfig),
);

/** <basePath>/_preview/:token — mounted before the public blog router. */
export const blogPreviewRouter = createBlogPreviewRouter(blogConfig, blogAdminConfig);

// --- Granting access (platform admins only) ------------------------------------

/**
 * /api/platform/blog-access — who may write for the blog.
 *
 * The person must already have an account. Signing up needs no studio (the
 * same path a new platform admin takes), so an SEO writer is never made to
 * invent one.
 */
export const blogAccessRouter = Router();
blogAccessRouter.use(authenticateOptional, requirePlatformAdmin);

blogAccessRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const rows = await prisma.blogAccess.findMany({
      where: { revokedAt: null },
      select: { id: true, role: true, grantedAt: true, user: { select: { id: true, email: true, name: true } } },
      orderBy: { grantedAt: 'asc' },
    });
    res.json({ items: rows });
  }),
);

const grantBody = z.object({
  email: z.string().trim().toLowerCase().email(),
  role: z.enum(['WRITER', 'EDITOR']),
});

blogAccessRouter.post(
  '/',
  validateBody(grantBody),
  asyncHandler(async (req, res) => {
    const { email, role } = req.body as z.infer<typeof grantBody>;
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true, name: true } });
    if (!user) {
      throw AppError.notFound(`No account uses ${email}. Ask them to sign up first — no studio is needed.`, 'USER_NOT_FOUND');
    }
    const grant = await withAudit(
      { ...auditContext(req), action: 'blog.access.grant', targetType: 'user', targetId: user.id },
      async (tx, audit) => {
        // Changing someone's role is revoke + grant, so the record shows both.
        const live = await tx.blogAccess.findFirst({ where: { userId: user.id, revokedAt: null } });
        if (live?.role === role) {
          audit({ metadata: { email, role, unchanged: true } });
          return live;
        }
        if (live) await tx.blogAccess.update({ where: { id: live.id }, data: { revokedAt: new Date() } });
        audit({ metadata: { email, role, previousRole: live?.role ?? null } });
        return tx.blogAccess.create({ data: { userId: user.id, role, grantedByUserId: req.auth!.userId } });
      },
    );
    res.status(201).json({ grant: { id: grant.id, role: grant.role, grantedAt: grant.grantedAt, user } });
  }),
);

blogAccessRouter.delete(
  '/:userId',
  asyncHandler(async (req, res) => {
    const userId = String(req.params.userId);
    if (!/^[0-9a-f-]{36}$/i.test(userId)) throw AppError.notFound('No blog access for that user.', 'BLOG_ACCESS_NOT_FOUND');
    const revoked = await withAudit(
      { ...auditContext(req), action: 'blog.access.revoke', targetType: 'user', targetId: userId },
      async (tx, audit) => {
        const live = await tx.blogAccess.findFirst({ where: { userId, revokedAt: null } });
        if (!live) return false;
        await tx.blogAccess.update({ where: { id: live.id }, data: { revokedAt: new Date() } });
        audit({ metadata: { role: live.role } });
        return true;
      },
    );
    if (!revoked) throw AppError.notFound('No blog access for that user.', 'BLOG_ACCESS_NOT_FOUND');
    res.status(204).end();
  }),
);

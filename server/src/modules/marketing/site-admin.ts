import type { Request } from 'express';
import type { z } from 'zod';
import { AppError } from '../../lib/app-error';
import { resolveBlogActor } from '../blog/blog.wiring';
import { findLiveGrant } from '../platform/platform.service';

/**
 * Who may change the things that belong to the whole site — robots.txt,
 * llms.txt, the sitemap's exclusions, the tracking settings — and the audit
 * context for those changes.
 *
 * Shared by site-files.route.ts and tracking.route.ts so that the gate and
 * the 404-for-outsiders behaviour cannot drift between the two.
 */

export const siteNotFound = () => new AppError('Not found.', 404, 'NOT_FOUND');

export const issuesOf = (error: z.ZodError) =>
  error.issues.map((issue) => ({ field: issue.path.join('.') || 'content', message: issue.message }));

export interface SiteActor {
  userId: string;
  email: string;
  /**
   * A live platform grant. Platform admins already resolve as blog EDITORs,
   * so this is the only thing that tells the two apart — and it is what the
   * custom code boxes require, because those put arbitrary script on every
   * public page.
   */
  isPlatformAdmin: boolean;
}

/**
 * An EDITOR, or nothing.
 *
 * A WRITER gets a 403 that says why; somebody with no blog access at all gets
 * the same bare 404 as the rest of the blog admin API, so the existence of
 * these endpoints is not a thing to discover.
 */
export async function requireSiteEditor(req: Request): Promise<SiteActor> {
  const actor = req.auth ? await resolveBlogActor(req.auth.userId, req.auth.email) : null;
  if (!actor) throw siteNotFound();
  if (actor.role !== 'EDITOR') {
    throw new AppError(
      'Only an editor can change these settings. They affect the whole site.',
      403,
      'BLOG_EDITOR_ONLY',
    );
  }
  return {
    userId: actor.userId,
    email: actor.email,
    isPlatformAdmin: !!(req.auth && (await findLiveGrant(req.auth.userId))),
  };
}

/**
 * The actor for the audit log.
 *
 * Not auditContext(): that reads `req.platform`, which only
 * requirePlatformAdmin sets, and these routes are open to any blog editor.
 */
export const siteAuditContext = (req: Request, actor: SiteActor) => ({
  actorUserId: actor.userId,
  actorEmail: actor.email,
  ip: req.ip ?? null,
  userAgent: req.headers['user-agent']?.slice(0, 255) ?? null,
});

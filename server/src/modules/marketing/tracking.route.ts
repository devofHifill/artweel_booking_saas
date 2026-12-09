import { Router, type Request } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/app-error';
import { ValidationError } from '../../middleware/validate';
import { asyncHandler } from '../../lib/async-handler';
import { authenticateOptional } from '../../middleware/authenticate';
import { rateLimit } from '../../middleware/rate-limit';
import { withAudit } from '../platform/audit.service';
import { issuesOf, requireSiteEditor, siteAuditContext, siteNotFound, type SiteActor } from './site-admin';
import { prisma } from '../../lib/prisma';
import { listSiteFileRevisions, readSiteFile, resetSiteFile, saveSiteFile } from './site-files';
import {
  DEFAULT_TRACKING,
  MAX_CODE_BYTES,
  MAX_DOMAINS,
  type TrackingSettings,
  checkTracking,
  normalizeTracking,
  parseTracking,
  refreshTracking,
  verificationLost,
} from './tracking';

/**
 * /api/site-tracking — the analytics IDs, the Search Console tag and the
 * three custom code boxes.
 *
 * Two permission levels, deliberately:
 *
 * - **The IDs and the switches** are a blog EDITOR's, like robots.txt. They
 *   are what the SEO desk was asking for, and the whole point of §5 is that
 *   pasting a measurement ID does not need a deploy.
 * - **The custom code boxes** are a platform admin's. They put arbitrary
 *   script on every public page, which is a different thing entirely from a
 *   measurement ID: an EDITOR can already publish post HTML, but that is
 *   sanitised and can carry no script. Handing out <head> would quietly turn
 *   the blog role into the ability to run code on the whole site.
 *
 * Everything is stored in one `site_files` row (key TRACKING) so that the
 * history, rollback and audit behaviour is the one already built for §6.
 */

export const trackingRouter = Router();

const settingsBody = z
  .object({
    ga4Id: z.string().max(60),
    ga4Enabled: z.boolean(),
    ga4ViaGtm: z.boolean(),
    gtmId: z.string().max(60),
    gtmEnabled: z.boolean(),
    // Long enough for the whole <meta> element, which is what Google shows
    // and therefore what somebody will paste. normalizeTracking unwraps it.
    gscTag: z.string().max(500),
    gscEnabled: z.boolean(),
    consent: z.enum(['OFF', 'REQUIRED']),
    headHtml: z.string().max(MAX_CODE_BYTES, 'That code is too long.'),
    bodyStartHtml: z.string().max(MAX_CODE_BYTES, 'That code is too long.'),
    bodyEndHtml: z.string().max(MAX_CODE_BYTES, 'That code is too long.'),
    extraDomains: z.array(z.string().max(255)).max(MAX_DOMAINS, 'That is too many domains.'),
  })
  .strict();

const putBody = z
  .object({
    settings: settingsBody,
    confirm: z
      .object({
        /** Required to save GA4 direct and Tag Manager together. */
        countsTwice: z.boolean().optional(),
        /** Required to stop serving a verification tag that is being served. */
        verification: z.boolean().optional(),
      })
      .optional(),
  })
  .strict();

/** The part only a platform admin may change. */
const codeOf = (s: TrackingSettings) =>
  JSON.stringify([s.headHtml, s.bodyStartHtml, s.bodyEndHtml, [...s.extraDomains].sort()]);

async function current(): Promise<{ settings: TrackingSettings; isDefault: boolean; updatedAt: Date | null; updatedByEmail: string | null }> {
  const file = await readSiteFile('TRACKING');
  return {
    settings: parseTracking(file.content),
    isDefault: file.isDefault,
    updatedAt: file.updatedAt,
    updatedByEmail: file.updatedByEmail,
  };
}

/**
 * What the screen shows. One shape for every answer this router gives,
 * revisions included: a thinner reply to a save was the one real bug the §6
 * browser walk found, because the screen reads the list straight afterwards.
 */
async function state(actor: SiteActor) {
  const [now, revisions] = await Promise.all([current(), listSiteFileRevisions('TRACKING')]);
  return {
    ...now,
    ...checkTracking(now.settings),
    canEditCode: actor.isPlatformAdmin,
    revisions: revisions.map((r) => ({
      id: r.id,
      savedByEmail: r.savedByEmail,
      createdAt: r.createdAt,
      settings: parseTracking(r.content),
    })),
  };
}

/**
 * Refuses a write that would change the custom code without a platform grant.
 * Called for saves, restores and resets alike — a restore that quietly put
 * back somebody's old <head> would be the same escalation by another door.
 */
function guardCode(actor: SiteActor, before: TrackingSettings, next: TrackingSettings): void {
  if (actor.isPlatformAdmin || codeOf(before) === codeOf(next)) return;
  throw new AppError(
    'Only a platform administrator can change the custom code or its allowed domains.',
    403,
    'TRACKING_CODE_ADMIN_ONLY',
  );
}

/** The two mistakes that are invisible until something external notices. */
function guardConfirmations(
  before: TrackingSettings,
  next: TrackingSettings,
  confirm: { countsTwice?: boolean; verification?: boolean } = {},
): void {
  if (verificationLost(before, next) && !confirm.verification) {
    throw new AppError(
      'This stops serving the Search Console verification tag the site serves now.',
      409,
      'TRACKING_DROPS_VERIFICATION',
    );
  }
  if (checkTracking(next).countsTwice && !confirm.countsTwice) {
    throw new AppError(
      'GA4 would load directly and through Tag Manager. Confirm if the container has no GA4 tag of its own.',
      409,
      'TRACKING_COUNTS_TWICE',
    );
  }
}

async function write(
  req: Request,
  actor: SiteActor,
  action: string,
  next: TrackingSettings,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await withAudit(
    { ...siteAuditContext(req, actor), action, targetType: 'site_tracking', targetId: 'TRACKING' },
    async (tx, audit) => {
      await saveSiteFile(tx, 'TRACKING', JSON.stringify(next, null, 2), actor.email);
      audit({
        metadata: {
          ga4: next.ga4Enabled ? (next.ga4ViaGtm ? 'via-gtm' : next.ga4Id) : 'off',
          gtm: next.gtmEnabled ? next.gtmId : 'off',
          verification: next.gscEnabled && next.gscTag ? 'on' : 'off',
          consent: next.consent,
          // The code itself is in the revision, not in the log: an audit row
          // is read in a hurry and 8 KB of script is not a summary.
          customCodeBytes: next.headHtml.length + next.bodyStartHtml.length + next.bodyEndHtml.length,
          ...metadata,
        },
      });
    },
  );
  // The public pages read a synchronous cache, so a save is only live once
  // this has run. In-process; another API container re-reads within a minute.
  await refreshTracking();
}

trackingRouter.use(rateLimit({ windowMs: 60_000, max: 300, name: 'site-tracking' }), authenticateOptional);

trackingRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    res.json(await state(await requireSiteEditor(req)));
  }),
);

/** A dry run: what is wrong with these settings, and what needs confirming. */
trackingRouter.post(
  '/check',
  asyncHandler(async (req, res) => {
    await requireSiteEditor(req);
    const parsed = settingsBody.safeParse(req.body);
    if (!parsed.success) throw new ValidationError('Those settings could not be checked.', issuesOf(parsed.error));
    const next = normalizeTracking(parsed.data);
    const { settings: before } = await current();
    res.json({
      settings: next,
      ...checkTracking(next),
      verificationLost: verificationLost(before, next),
    });
  }),
);

trackingRouter.put(
  '/',
  asyncHandler(async (req, res) => {
    const actor = await requireSiteEditor(req);
    const parsed = putBody.safeParse(req.body);
    if (!parsed.success) throw new ValidationError('Those settings could not be saved.', issuesOf(parsed.error));

    const next = normalizeTracking(parsed.data.settings);
    const { settings: before, isDefault: wasDefault } = await current();

    guardCode(actor, before, next);

    const errors = checkTracking(next).problems.filter((p) => p.severity === 'error');
    if (errors.length) {
      throw new ValidationError(
        'Those settings would not work.',
        errors.map((p) => ({ field: 'settings', message: p.message })),
      );
    }

    guardConfirmations(before, next, parsed.data.confirm);

    await write(req, actor, 'site_tracking.update', next, { wasDefault });
    res.json(await state(actor));
  }),
);

/** Back to the built-in settings: the verification tag, and nothing else. */
trackingRouter.post(
  '/reset',
  asyncHandler(async (req, res) => {
    const actor = await requireSiteEditor(req);
    const { settings: before } = await current();
    guardCode(actor, before, DEFAULT_TRACKING);
    guardConfirmations(before, DEFAULT_TRACKING, req.body?.confirm ?? {});

    await withAudit(
      {
        ...siteAuditContext(req, actor),
        action: 'site_tracking.reset',
        targetType: 'site_tracking',
        targetId: 'TRACKING',
      },
      async (tx, audit) => {
        await resetSiteFile(tx, 'TRACKING');
        audit({ metadata: {} });
      },
    );
    await refreshTracking();
    res.json(await state(actor));
  }),
);

trackingRouter.post(
  '/revisions/:id/restore',
  asyncHandler(async (req, res) => {
    const actor = await requireSiteEditor(req);
    const id = String(req.params.id);
    const revision = await prisma.siteFileRevision.findFirst({
      where: { id, key: 'TRACKING' },
      select: { content: true },
    });
    if (!revision) throw siteNotFound();

    const next = parseTracking(revision.content);
    const { settings: before } = await current();
    guardCode(actor, before, next);
    guardConfirmations(before, next, req.body?.confirm ?? {});

    await write(req, actor, 'site_tracking.restore_revision', next, { revisionId: id });
    res.json(await state(actor));
  }),
);

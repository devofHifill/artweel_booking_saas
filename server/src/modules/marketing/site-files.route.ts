import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/app-error';
import { ValidationError } from '../../middleware/validate';
import { asyncHandler } from '../../lib/async-handler';
import { authenticateOptional } from '../../middleware/authenticate';
import { rateLimit } from '../../middleware/rate-limit';
import { withAudit } from '../platform/audit.service';
import { issuesOf, requireSiteEditor, siteAuditContext, siteNotFound } from './site-admin';
import {
  MAX_SITE_FILE_BYTES,
  SITE_FILE_KEYS,
  type SiteFileKey,
  checkRobots,
  listSiteFileRevisions,
  readSiteFile,
  resetSiteFile,
  saveSiteFile,
} from './site-files';

/**
 * /api/site-files — robots.txt, llms.txt and the sitemap's exclusion list.
 *
 * Same people as the blog editor, because the SEO team is who these are for,
 * but EDITOR only: every one of these files can change how the whole site is
 * crawled, which is not a writer's decision to make by accident.
 *
 * Someone with no blog access gets the plain 404 the blog admin API gives,
 * so the existence of these endpoints is not a thing to discover.
 */

export const siteFilesRouter = Router();

const keyParam = (value: string): SiteFileKey => {
  const key = value.toUpperCase().replace(/-/g, '_') as SiteFileKey;
  if (!SITE_FILE_KEYS.includes(key)) throw siteNotFound();
  return key;
};

const saveBody = z
  .object({
    content: z.string().max(MAX_SITE_FILE_BYTES, 'That file is too large.'),
    /** Required to save a robots.txt that hides the whole site. */
    confirmBlocksEverything: z.boolean().optional(),
  })
  .strict();

/** What the editor shows for one file. */
async function state(key: SiteFileKey) {
  const [file, revisions] = await Promise.all([readSiteFile(key), listSiteFileRevisions(key)]);
  return {
    ...file,
    ...(key === 'ROBOTS' ? checkRobots(file.content) : {}),
    revisions: revisions.map((r) => ({
      id: r.id,
      savedByEmail: r.savedByEmail,
      createdAt: r.createdAt,
      content: r.content,
    })),
  };
}

siteFilesRouter.use(rateLimit({ windowMs: 60_000, max: 300, name: 'site-files' }), authenticateOptional);

siteFilesRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    await requireSiteEditor(req);
    const items = await Promise.all(SITE_FILE_KEYS.map((key) => state(key)));
    res.json({ items });
  }),
);

siteFilesRouter.get(
  '/:key',
  asyncHandler(async (req, res) => {
    await requireSiteEditor(req);
    res.json({ file: await state(keyParam(String(req.params.key))) });
  }),
);

/** A dry run: what is wrong with this text, without saving it. */
siteFilesRouter.post(
  '/:key/check',
  asyncHandler(async (req, res) => {
    await requireSiteEditor(req);
    const key = keyParam(String(req.params.key));
    const parsed = saveBody.safeParse(req.body);
    if (!parsed.success) throw new ValidationError('That file could not be checked.', issuesOf(parsed.error));
    res.json(key === 'ROBOTS' ? checkRobots(parsed.data.content) : { problems: [], blocksEverything: false });
  }),
);

siteFilesRouter.put(
  '/:key',
  asyncHandler(async (req, res) => {
    const actor = await requireSiteEditor(req);
    const key = keyParam(String(req.params.key));
    const parsed = saveBody.safeParse(req.body);
    if (!parsed.success) throw new ValidationError('That file could not be saved.', issuesOf(parsed.error));
    const { content, confirmBlocksEverything } = parsed.data;

    if (key === 'ROBOTS') {
      const { problems, blocksEverything } = checkRobots(content);
      const errors = problems.filter((p) => p.severity === 'error');
      if (errors.length) {
        throw new ValidationError(
          'That robots.txt has lines crawlers cannot read.',
          errors.map((p) => ({ field: 'content', message: p.line ? `Line ${p.line}: ${p.message}` : p.message })),
        );
      }
      // The expensive mistake, and the one nobody notices for weeks. Refused
      // unless the caller says plainly that it is what they meant.
      if (blocksEverything && !confirmBlocksEverything) {
        throw new AppError(
          'This robots.txt tells every crawler to stay off the whole site. Confirm if that is what you want.',
          409,
          'ROBOTS_BLOCKS_EVERYTHING',
        );
      }
    }

    await withAudit(
      { ...siteAuditContext(req, actor), action: 'site_file.update', targetType: 'site_file', targetId: key },
      async (tx, audit) => {
        const before = await tx.siteFile.findUnique({ where: { key }, select: { content: true } });
        const result = await saveSiteFile(tx, key, content, actor.email);
        audit({
          metadata: {
            key,
            wasDefault: !before,
            bytes: content.length,
            ...(key === 'ROBOTS' ? { blocksEverything: checkRobots(content).blocksEverything } : {}),
          },
        });
        return result;
      },
    );

    // state(), not the write's own return: every response about a file has the
    // same shape, revisions included. A thinner one crashed the editor.
    res.json({ file: await state(key) });
  }),
);

/** Back to the built-in text. */
siteFilesRouter.post(
  '/:key/reset',
  asyncHandler(async (req, res) => {
    const actor = await requireSiteEditor(req);
    const key = keyParam(String(req.params.key));
    await withAudit(
      { ...siteAuditContext(req, actor), action: 'site_file.reset', targetType: 'site_file', targetId: key },
      async (tx, audit) => {
        await resetSiteFile(tx, key);
        audit({ metadata: { key } });
      },
    );
    res.json({ file: await state(key) });
  }),
);

siteFilesRouter.post(
  '/:key/revisions/:id/restore',
  asyncHandler(async (req, res) => {
    const actor = await requireSiteEditor(req);
    const key = keyParam(String(req.params.key));
    const id = String(req.params.id);

    await withAudit(
      { ...siteAuditContext(req, actor), action: 'site_file.restore_revision', targetType: 'site_file', targetId: key },
      async (tx, audit) => {
        const revision = await tx.siteFileRevision.findFirst({ where: { id, key }, select: { content: true } });
        if (!revision) throw siteNotFound();
        await saveSiteFile(tx, key, revision.content, actor.email);
        audit({ metadata: { key, revisionId: id } });
      },
    );

    res.json({ file: await state(key) });
  }),
);

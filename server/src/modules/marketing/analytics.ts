import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';

/**
 * Records a page view as an aggregate counter.
 *
 * No cookie, no identifier, nothing that can be tied back to a person — only
 * "this path was viewed N times on this day, from this referring host". That
 * is enough to tell which content works, and it is why the site needs no
 * consent banner.
 *
 * Fire-and-forget: an analytics write must never delay or fail a page.
 */
export function recordView(path: string, referrer: string | undefined, source?: string) {
  const day = new Date().toISOString().slice(0, 10);

  // Empty string, never null — see the schema comment. A nullable column in
  // the unique index would make every direct visit its own row.
  let referrerHost = '';
  if (referrer) {
    try {
      // Host only. A full referrer can carry a search query or a private
      // page title, neither of which we have any business storing.
      referrerHost = new URL(referrer).hostname;
    } catch {
      referrerHost = '';
    }
  }

  void prisma.marketingEvent
    .upsert({
      where: {
        day_path_referrerHost_source: {
          day,
          path,
          referrerHost,
          source: source ?? '',
        },
      },
      create: { day, path, referrerHost, source: source ?? '', views: 1 },
      update: { views: { increment: 1 } },
    })
    .catch((err) => {
      logger.debug({ err }, 'Analytics write failed');
    });
}

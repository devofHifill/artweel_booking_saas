import { Router, type NextFunction, type Request, type Response } from 'express';
import { renderFeed } from './feed';
import { renderArchive, renderIndex, renderPost, type ArchiveKind } from './render';
import type { BlogConfig, BlogListQuery } from './types';

/**
 * The public blog: index, posts, category/tag/author archives and the feed.
 *
 * Anything the blog does not have calls next() with no error, so the host's
 * own 404 page answers — a missing post looks like any other missing page.
 * Drafts, archived posts and scheduled posts are "missing" until public.
 */
export function createBlogPublicRouter(cfg: BlogConfig): Router {
  const router = Router();
  const base = cfg.basePath;
  const now = () => (cfg.now ? cfg.now() : new Date());

  const wrap =
    (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
    (req: Request, res: Response, next: NextFunction) => {
      fn(req, res, next).catch(next);
    };

  /** ?page=N. Returns null for anything that is not a clean page number > 1. */
  function pageParam(req: Request): number | 'bad' {
    const raw = req.query.page;
    if (raw === undefined) return 1;
    if (typeof raw !== 'string' || !/^[1-9][0-9]{0,4}$/.test(raw)) return 'bad';
    return Number(raw);
  }

  function html(res: Response, body: string) {
    // Revalidate every time: an editor fixing a typo must see the fix on the
    // next load, not five minutes later. Express's ETag turns an unchanged
    // page into a 304, so this costs a round trip, not a re-download.
    res.set('Cache-Control', 'public, no-cache');
    res.type('html').send(body);
  }

  function view(req: Request) {
    if (!cfg.onView) return;
    try {
      cfg.onView(req.path, req.get('referer'), typeof req.query.utm_source === 'string' ? req.query.utm_source : undefined);
    } catch {
      // Analytics must never fail a page.
    }
  }

  async function list(req: Request, res: Response, next: NextFunction, filter: Omit<BlogListQuery, 'page' | 'perPage'>, archive?: ArchiveKind) {
    const pageNo = pageParam(req);
    if (pageNo === 'bad') return next();
    // ?page=1 is the same page as no parameter: one URL per page.
    if (req.query.page === '1') {
      res.redirect(301, req.path);
      return;
    }
    const at = now();
    const [{ items, total }, categories] = await Promise.all([
      cfg.store.listPublished({ ...filter, page: pageNo, perPage: cfg.perPage }, at),
      cfg.store.listActiveCategories(at),
    ]);
    // Past the last page is a 404, not an empty page; page 1 may be empty.
    if (pageNo > 1 && items.length === 0) return next();
    view(req);
    const input = { posts: items, total, pageNo, categories };
    html(res, archive ? renderArchive(cfg, archive, input) : renderIndex(cfg, input));
  }

  // /blog/ → /blog, so there is one URL.
  router.get(`${base}/`, (req, res, next) => {
    if (req.originalUrl.split('?')[0] !== `${base}/`) return next();
    const q = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    res.redirect(301, `${base}${q}`);
  });

  router.get(base, wrap(async (req, res, next) => list(req, res, next, {})));

  router.get(
    `${base}/feed.xml`,
    wrap(async (_req, res) => {
      const { items } = await cfg.store.listPublished({ page: 1, perPage: 20 }, now());
      res.set('Cache-Control', 'public, max-age=900');
      res.type('application/rss+xml').send(renderFeed(cfg, items));
    }),
  );

  router.get(
    `${base}/category/:slug`,
    wrap(async (req, res, next) => {
      const category = await cfg.store.getCategoryBySlug(String(req.params.slug));
      if (!category) return next();
      await list(req, res, next, { categoryId: category.id }, { kind: 'category', category });
    }),
  );

  router.get(
    `${base}/tag/:slug`,
    wrap(async (req, res, next) => {
      const tag = await cfg.store.getTagBySlug(String(req.params.slug));
      if (!tag) return next();
      await list(req, res, next, { tagId: tag.id }, { kind: 'tag', tag });
    }),
  );

  router.get(
    `${base}/author/:slug`,
    wrap(async (req, res, next) => {
      const slug = String(req.params.slug);
      const author = await cfg.store.getAuthorBySlug(slug);
      if (!author) {
        // An old address of a renamed author answers 301 to the current one.
        const current = await cfg.store.findAuthorRedirect(slug);
        if (current && current !== slug && (await cfg.store.getAuthorBySlug(current))) {
          res.redirect(301, `${base}/author/${current}`);
          return;
        }
        return next();
      }
      await list(req, res, next, { authorId: author.id }, { kind: 'author', author });
    }),
  );

  router.get(
    `${base}/:slug`,
    wrap(async (req, res, next) => {
      const slug = String(req.params.slug);
      const at = now();
      const post = await cfg.store.getPublishedBySlug(slug, at);
      if (!post) {
        // An old slug of a post that was renamed answers 301 to the new one —
        // but only if that post is itself public.
        const current = await cfg.store.findRedirect(slug);
        if (current && current !== slug && (await cfg.store.getPublishedBySlug(current, at))) {
          res.redirect(301, `${base}/${current}`);
          return;
        }
        return next();
      }
      const related = await cfg.store.related(post, 3, at);
      view(req);
      html(res, renderPost(cfg, post, related));
    }),
  );

  return router;
}

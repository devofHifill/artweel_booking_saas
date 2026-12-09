import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { z, type ZodTypeAny } from 'zod';
import { generatedPostSchema, renderPost } from './render';
import { MAX_SCHEMA_BYTES, mergeSchema, parseCustomSchema } from './schema';
import { sanitizePostHtml } from './sanitize';
import { blogUrl } from './seo';
import { isValidSlug, readingMinutes, slugify, textOf } from './text';
import { makePreviewToken, readPreviewToken } from './preview';
import type {
  BlogActor,
  BlogAdminConfig,
  BlogAdminPost,
  BlogConfig,
  BlogPostWrite,
} from './types';

/**
 * The blog's admin API, for the editor (Phase 3) and nothing else.
 *
 * Mounted by the host at any prefix (BookAIHub: /api/blog-admin). The host
 * decides who gets in (`resolveActor`) and how errors look (`error`); the
 * rules about what a WRITER and an EDITOR may do live here, so every platform
 * enforces the same ones.
 */

// --- Validation ----------------------------------------------------------------

/** Ids are opaque strings: uuid in Postgres, ObjectId in Mongo. */
const id = z.string().min(1).max(64);
/** Uploaded (site-relative) or absolute https. Never javascript:, data: and the like. */
const imageUrl = z
  .string()
  .max(2000)
  .refine((u) => /^\/(?!\/)/.test(u) || /^https:\/\//.test(u), 'Must be an uploaded image or an https:// address.');

const image = z.object({
  url: imageUrl,
  alt: z.string().trim().max(300),
  width: z.number().int().positive().max(20000).nullable(),
  height: z.number().int().positive().max(20000).nullable(),
});

const faq = z.object({
  q: z.string().trim().min(1).max(300),
  a: z.string().trim().min(1).max(2000),
});

const postFields = z
  .object({
    title: z.string().trim().min(1, 'Give the post a title.').max(200),
    slug: z.string().trim().toLowerCase().max(80),
    excerpt: z.string().trim().max(400),
    contentHtml: z.string().max(400_000),
    authorId: id.nullable(),
    categoryId: id.nullable(),
    tags: z.array(z.string().trim().min(1).max(40)).max(15),
    cover: image.nullable(),
    ogImageUrl: imageUrl.nullable(),
    seoTitle: z.string().trim().max(120),
    metaDescription: z.string().trim().max(320),
    socialTitle: z.string().trim().max(120),
    socialDescription: z.string().trim().max(320),
    canonicalUrl: z.string().trim().url().max(2000).refine((u) => /^https?:\/\//.test(u), 'Must be an http(s) address.').nullable(),
    noindex: z.boolean(),
    nofollow: z.boolean(),
    focusKeyword: z.string().trim().max(80),
    /*
      Not validated as JSON here: a draft autosaves every 20 seconds and an
      editor is often mid-block when the timer fires. Refusing the save would
      lose their work. The publish route is where it has to parse, and the
      renderer falls back to the generated blocks if it does not.
    */
    schemaJson: z.string().max(MAX_SCHEMA_BYTES),
    schemaMode: z.enum(['EXTEND', 'REPLACE']),
    faqs: z.array(faq).max(20),
  })
  .partial()
  .strict();

const createBody = postFields.extend({ title: z.string().trim().min(1, 'Give the post a title.').max(200) });
const updateBody = postFields.extend({ baseUpdatedAt: z.string().datetime({ offset: true }).optional() });
const publishBody = z.object({ at: z.string().datetime({ offset: true }).optional() }).strict();
const restoreBody = z.object({ baseUpdatedAt: z.string().datetime({ offset: true }).optional() }).strict();

const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  perPage: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED', 'SCHEDULED', 'LIVE']).optional(),
  q: z.string().trim().max(200).optional(),
  categoryId: id.optional(),
  authorId: id.optional(),
});

const authorBody = z
  .object({
    name: z.string().trim().min(1).max(120),
    // The slug is the one field that is lower-cased, because it is a URL.
    // Everything else is trimmed and otherwise left exactly as typed.
    slug: z.string().trim().toLowerCase().max(80).optional(),
    role: z.string().trim().max(120).default(''),
    location: z.string().trim().max(120).default(''),
    bio: z.string().trim().max(1000).default(''),
    avatarUrl: imageUrl.nullable().default(null),
  })
  .strict();

const categoryBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    slug: z.string().trim().toLowerCase().max(80).optional(),
    description: z.string().trim().max(500).default(''),
  })
  .strict();

// --- Helpers -------------------------------------------------------------------

/** What the editor shows as the post's state. */
export function postState(post: { status: string; publishedAt: Date | null }, now: Date): 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'ARCHIVED' {
  if (post.status === 'PUBLISHED') {
    return post.publishedAt && post.publishedAt > now ? 'SCHEDULED' : 'PUBLISHED';
  }
  return post.status as 'DRAFT' | 'ARCHIVED';
}

/** Has the public ever been able to see this post at its current slug? */
function wasPublic(post: BlogAdminPost, now: Date): boolean {
  return (
    (post.status === 'PUBLISHED' || post.status === 'ARCHIVED') && !!post.publishedAt && post.publishedAt <= now
  );
}

function toWrite(post: BlogAdminPost): BlogPostWrite {
  return {
    title: post.title,
    slug: post.slug,
    excerpt: post.excerpt,
    contentHtml: post.contentHtml,
    readingMinutes: post.readingMinutes,
    authorId: post.author?.id ?? null,
    categoryId: post.category?.id ?? null,
    tags: post.tags.map((t) => t.name),
    cover: post.cover,
    ogImageUrl: post.ogImageUrl,
    seoTitle: post.seoTitle,
    metaDescription: post.metaDescription,
    socialTitle: post.socialTitle,
    socialDescription: post.socialDescription,
    canonicalUrl: post.canonicalUrl,
    noindex: post.noindex,
    nofollow: post.nofollow,
    focusKeyword: post.focusKeyword,
    schemaJson: post.schemaJson,
    schemaMode: post.schemaMode,
    faqs: post.faqs,
  };
}

// --- Router --------------------------------------------------------------------

export function createBlogAdminRouter(cfg: BlogConfig, admin: BlogAdminConfig): Router {
  const router = Router();
  const store = admin.store;
  const now = () => (cfg.now ? cfg.now() : new Date());

  const fail = (status: number, code: string, message: string) => admin.error(status, code, message);

  function parse<S extends ZodTypeAny>(schema: S, value: unknown): z.infer<S> {
    const result = schema.safeParse(value);
    if (!result.success) {
      throw admin.error(
        422,
        'VALIDATION_FAILED',
        'The submitted details are not valid.',
        result.error.issues.map((issue) => ({ field: issue.path.join('.') || '(root)', message: issue.message })),
      );
    }
    return result.data;
  }

  const handle =
    (fn: (req: Request, res: Response, actor: BlogActor) => Promise<void>): RequestHandler =>
    (req, res, next) => {
      fn(req, res, res.locals.blogActor as BlogActor).catch(next);
    };

  const editorOnly = (actor: BlogActor) => {
    if (actor.role !== 'EDITOR') throw fail(403, 'BLOG_EDITOR_ONLY', 'Only an editor can do that.');
  };

  function view(post: BlogAdminPost) {
    const at = now();
    const state = postState(post, at);
    return {
      ...post,
      state,
      url: blogUrl(cfg, `/${post.slug}`),
      isLive: state === 'PUBLISHED',
    };
  }

  async function load(postId: string): Promise<BlogAdminPost> {
    const post = await store.get(postId);
    if (!post) throw fail(404, 'BLOG_POST_NOT_FOUND', 'No such post.');
    return post;
  }

  async function uniqueSlug(base: string, exceptPostId?: string): Promise<string> {
    const root = (slugify(base) || 'post').replace(/^(category|tag|author|feed|page)$/, '$1-post');
    let slug = root;
    for (let n = 2; await store.slugTaken(slug, exceptPostId); n++) {
      slug = `${root.slice(0, 76)}-${n}`;
    }
    return slug;
  }

  async function checkSlug(slug: string, postId?: string) {
    if (!isValidSlug(slug)) {
      throw fail(422, 'BLOG_SLUG_INVALID', 'Use lowercase letters, numbers and single hyphens, up to 80 characters.');
    }
    if (await store.slugTaken(slug, postId)) {
      throw fail(409, 'BLOG_SLUG_TAKEN', 'Another post already uses that address.');
    }
  }

  /** Applies a validated patch to the current values and recomputes what derives from them. */
  function merge(base: BlogPostWrite, patch: z.infer<typeof postFields>): BlogPostWrite {
    const next: BlogPostWrite = { ...base };
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) (next as unknown as Record<string, unknown>)[key] = value;
    }
    next.contentHtml = sanitizePostHtml(next.contentHtml);
    next.readingMinutes = readingMinutes(next.contentHtml);
    next.tags = [...new Map(next.tags.map((t) => [slugify(t), t] as const)).entries()]
      .filter(([slug]) => slug)
      .map(([, name]) => name);
    return next;
  }

  // Who may be here at all. Outsiders get the host's plain 404.
  router.use((req, res, next) => {
    admin
      .resolveActor(req)
      .then((actor) => {
        if (!actor) return admin.notFound(req, res, next);
        res.locals.blogActor = actor;
        next();
      })
      .catch(next);
  });

  router.get(
    '/me',
    handle(async (_req, res, actor) => {
      res.json({
        role: actor.role,
        email: actor.email,
        blog: { basePath: cfg.basePath, url: blogUrl(cfg), title: cfg.blogTitle, siteName: cfg.siteName },
        ctaBlocks: Object.entries(cfg.ctaBlocks).map(([key, block]) => ({ key, label: block.label })),
      });
    }),
  );

  // --- Posts ---------------------------------------------------------------

  router.get(
    '/posts',
    handle(async (req, res) => {
      const query = parse(listQuery, req.query);
      const { items, total } = await store.list(query, now());
      const at = now();
      res.json({
        items: items.map((p) => ({ ...p, state: postState(p, at) })),
        total,
        page: query.page,
        perPage: query.perPage,
      });
    }),
  );

  router.post(
    '/posts',
    handle(async (req, res, actor) => {
      const body = parse(createBody, req.body);
      const empty: BlogPostWrite = {
        title: body.title,
        slug: '',
        excerpt: '',
        contentHtml: '',
        readingMinutes: 1,
        authorId: null,
        categoryId: null,
        tags: [],
        cover: null,
        ogImageUrl: null,
        seoTitle: '',
        metaDescription: '',
        socialTitle: '',
        socialDescription: '',
        canonicalUrl: null,
        noindex: false,
        nofollow: false,
        focusKeyword: '',
        schemaJson: '',
        schemaMode: 'EXTEND',
        faqs: [],
      };
      const data = merge(empty, body);
      if (body.slug) {
        await checkSlug(body.slug);
        data.slug = body.slug;
      } else {
        data.slug = await uniqueSlug(body.title);
      }
      const post = await store.create(data, actor);
      res.status(201).json({ post: view(post) });
    }),
  );

  router.get(
    '/posts/:id',
    handle(async (req, res) => {
      res.json({ post: view(await load(String(req.params.id))) });
    }),
  );

  router.patch(
    '/posts/:id',
    handle(async (req, res, actor) => {
      const { baseUpdatedAt, ...patch } = parse(updateBody, req.body);
      const current = await load(String(req.params.id));
      const at = now();
      if (actor.role === 'WRITER' && current.status !== 'DRAFT') {
        throw fail(403, 'BLOG_WRITER_DRAFTS_ONLY', 'Writers can only edit drafts. Ask an editor to unpublish it first.');
      }
      const data = merge(toWrite(current), patch);
      let redirectFrom: string | null = null;
      if (data.slug !== current.slug) {
        await checkSlug(data.slug, current.id);
        if (wasPublic(current, at)) redirectFrom = current.slug;
      }
      const saved = await store.update(current.id, data, actor, {
        expectedUpdatedAt: baseUpdatedAt ? new Date(baseUpdatedAt) : undefined,
        redirectFrom,
        metadata: { fields: Object.keys(patch) },
      });
      if (saved === 'stale') {
        res.status(409).json({
          error: {
            code: 'BLOG_EDIT_CONFLICT',
            message: 'Someone else saved this post after you opened it. Reload to see their changes.',
          },
          post: view(await load(current.id)),
        });
        return;
      }
      res.json({ post: view(saved) });
    }),
  );

  /**
   * What this post's structured data looks like: what the blog derived, what
   * the editor wrote, and what the page will actually carry.
   *
   * Read-only, and the only honest way to offer "extend or replace" — an
   * editor cannot avoid duplicating a block they cannot see.
   */
  router.get(
    '/posts/:id/schema',
    handle(async (req, res) => {
      const post = await load(String(req.params.id));
      const generated = generatedPostSchema(cfg, post);
      const { blocks, error } = parseCustomSchema(post.schemaJson);
      res.json({
        generated,
        custom: blocks,
        merged: mergeSchema(generated, post.schemaJson, post.schemaMode),
        error,
      });
    }),
  );

  router.post(
    '/posts/:id/publish',
    handle(async (req, res, actor) => {
      editorOnly(actor);
      const body = parse(publishBody, req.body ?? {});
      const post = await load(String(req.params.id));
      const at = now();
      if (!textOf(post.contentHtml)) throw fail(422, 'BLOG_POST_EMPTY', 'Write something before publishing.');
      if (!isValidSlug(post.slug)) throw fail(422, 'BLOG_SLUG_INVALID', 'Fix the post address before publishing.');
      // A draft may hold half-written JSON-LD; a live page may not.
      const schema = parseCustomSchema(post.schemaJson);
      if (schema.error) throw fail(422, 'BLOG_SCHEMA_INVALID', `Fix the custom schema before publishing. ${schema.error}`);
      // An explicit time wins. Otherwise keep an original date already in the
      // past (re-publishing keeps the post's age), else now.
      const when = body.at ? new Date(body.at) : post.publishedAt && post.publishedAt <= at ? post.publishedAt : at;
      const saved = await store.setStatus(post.id, 'PUBLISHED', when, actor, 'blog.post.publish');
      res.json({ post: view(saved) });
    }),
  );

  router.post(
    '/posts/:id/unpublish',
    handle(async (req, res, actor) => {
      editorOnly(actor);
      const post = await load(String(req.params.id));
      const saved = await store.setStatus(post.id, 'DRAFT', post.publishedAt, actor, 'blog.post.unpublish');
      res.json({ post: view(saved) });
    }),
  );

  router.post(
    '/posts/:id/archive',
    handle(async (req, res, actor) => {
      editorOnly(actor);
      const post = await load(String(req.params.id));
      const saved = await store.setStatus(post.id, 'ARCHIVED', post.publishedAt, actor, 'blog.post.archive');
      res.json({ post: view(saved) });
    }),
  );

  router.delete(
    '/posts/:id',
    handle(async (req, res, actor) => {
      editorOnly(actor);
      const post = await load(String(req.params.id));
      if (post.status === 'PUBLISHED') {
        throw fail(409, 'BLOG_POST_PUBLISHED', 'Unpublish or archive the post before deleting it.');
      }
      await store.remove(post.id, actor);
      res.status(204).end();
    }),
  );

  router.get(
    '/posts/:id/revisions',
    handle(async (req, res) => {
      const post = await load(String(req.params.id));
      res.json({ items: await store.revisions(post.id) });
    }),
  );

  router.post(
    '/posts/:id/revisions/:revisionId/restore',
    handle(async (req, res, actor) => {
      const body = parse(restoreBody, req.body ?? {});
      const post = await load(String(req.params.id));
      if (actor.role === 'WRITER' && post.status !== 'DRAFT') {
        throw fail(403, 'BLOG_WRITER_DRAFTS_ONLY', 'Writers can only edit drafts.');
      }
      const rev = await store.revision(post.id, String(req.params.revisionId));
      if (!rev) throw fail(404, 'BLOG_REVISION_NOT_FOUND', 'No such revision.');
      const data = merge(toWrite(post), { title: rev.title, contentHtml: rev.contentHtml });
      const saved = await store.update(post.id, data, actor, {
        expectedUpdatedAt: body.baseUpdatedAt ? new Date(body.baseUpdatedAt) : undefined,
        action: 'blog.post.restore_revision',
        metadata: { revisionId: req.params.revisionId },
      });
      if (saved === 'stale') throw fail(409, 'BLOG_EDIT_CONFLICT', 'Someone else saved this post after you opened it. Reload first.');
      res.json({ post: view(saved) });
    }),
  );

  router.post(
    '/posts/:id/preview',
    handle(async (req, res) => {
      const post = await load(String(req.params.id));
      const expiresAt = new Date(now().getTime() + admin.previewTtlMs);
      const token = makePreviewToken(admin.previewSecret, post.id, expiresAt);
      res.json({ url: blogUrl(cfg, `/_preview/${token}`), expiresAt });
    }),
  );

  // --- Authors and categories ---------------------------------------------

  router.get('/authors', handle(async (_req, res) => void res.json({ items: await store.listAuthors() })));

  router.post(
    '/authors',
    handle(async (req, res, actor) => {
      editorOnly(actor);
      const body = parse(authorBody, req.body);
      const slug = body.slug || slugify(body.name);
      if (!isValidSlug(slug)) throw fail(422, 'BLOG_SLUG_INVALID', 'That author page address is not valid.');
      if (await store.authorSlugTaken(slug)) throw fail(409, 'BLOG_SLUG_TAKEN', 'Another author already uses that page address.');
      const author = await store.createAuthor({ ...body, slug }, actor);
      res.status(201).json({ author });
    }),
  );

  router.patch(
    '/authors/:id',
    handle(async (req, res, actor) => {
      editorOnly(actor);
      const body = parse(authorBody, req.body);
      const slug = body.slug || slugify(body.name);
      if (!isValidSlug(slug)) throw fail(422, 'BLOG_SLUG_INVALID', 'That author page address is not valid.');
      if (await store.authorSlugTaken(slug, String(req.params.id))) {
        throw fail(409, 'BLOG_SLUG_TAKEN', 'Another author already uses that page address.');
      }
      const author = await store.updateAuthor(String(req.params.id), { ...body, slug }, actor);
      if (!author) throw fail(404, 'BLOG_AUTHOR_NOT_FOUND', 'No such author.');
      res.json({ author });
    }),
  );

  router.delete(
    '/authors/:id',
    handle(async (req, res, actor) => {
      editorOnly(actor);
      // Posts keep existing; they lose their byline (ON DELETE SET NULL).
      if (!(await store.removeAuthor(String(req.params.id), actor))) throw fail(404, 'BLOG_AUTHOR_NOT_FOUND', 'No such author.');
      res.status(204).end();
    }),
  );

  router.get('/categories', handle(async (_req, res) => void res.json({ items: await store.listCategories() })));

  router.post(
    '/categories',
    handle(async (req, res, actor) => {
      editorOnly(actor);
      const body = parse(categoryBody, req.body);
      const slug = body.slug || slugify(body.name);
      if (!isValidSlug(slug)) throw fail(422, 'BLOG_SLUG_INVALID', 'That category address is not valid.');
      if (await store.categorySlugTaken(slug)) throw fail(409, 'BLOG_SLUG_TAKEN', 'Another category already uses that address.');
      const category = await store.createCategory({ ...body, slug }, actor);
      res.status(201).json({ category });
    }),
  );

  router.patch(
    '/categories/:id',
    handle(async (req, res, actor) => {
      editorOnly(actor);
      const body = parse(categoryBody, req.body);
      const slug = body.slug || slugify(body.name);
      if (!isValidSlug(slug)) throw fail(422, 'BLOG_SLUG_INVALID', 'That category address is not valid.');
      if (await store.categorySlugTaken(slug, String(req.params.id))) {
        throw fail(409, 'BLOG_SLUG_TAKEN', 'Another category already uses that address.');
      }
      const category = await store.updateCategory(String(req.params.id), { ...body, slug }, actor);
      if (!category) throw fail(404, 'BLOG_CATEGORY_NOT_FOUND', 'No such category.');
      res.json({ category });
    }),
  );

  router.delete(
    '/categories/:id',
    handle(async (req, res, actor) => {
      editorOnly(actor);
      if (!(await store.removeCategory(String(req.params.id), actor))) {
        throw fail(404, 'BLOG_CATEGORY_NOT_FOUND', 'No such category.');
      }
      res.status(204).end();
    }),
  );

  router.get('/tags', handle(async (_req, res) => void res.json({ items: await store.listTags() })));

  // --- Images ----------------------------------------------------------------

  router.get('/media', handle(async (_req, res) => void res.json({ items: await admin.media.list() })));

  router.post(
    '/media',
    handle(async (req, res) => {
      res.status(201).json({ image: await admin.media.upload(req) });
    }),
  );

  return router;
}

/**
 * GET <basePath>/_preview/<token> — a post as it is saved now, whatever its
 * status, for anyone holding an unexpired link. Never cached, never indexed.
 */
export function createBlogPreviewRouter(cfg: BlogConfig, admin: BlogAdminConfig): Router {
  const router = Router();
  router.get(`${cfg.basePath}/_preview/:token`, (req: Request, res: Response, next: NextFunction) => {
    (async () => {
      const at = cfg.now ? cfg.now() : new Date();
      const postId = readPreviewToken(admin.previewSecret, String(req.params.token), at);
      const post = postId ? await admin.store.get(postId) : null;
      if (!post) return next();
      const state = postState(post, at);
      const note =
        state === 'PUBLISHED'
          ? 'Preview of the saved version. This post is live.'
          : state === 'SCHEDULED'
            ? `Preview. This post goes live on ${post.publishedAt!.toUTCString().slice(0, 16)}.`
            : state === 'ARCHIVED'
              ? 'Preview. This post is archived and not public.'
              : 'Preview. This is a draft and not public.';
      res.set('Cache-Control', 'private, no-store');
      res.set('X-Robots-Tag', 'noindex, nofollow');
      res.type('html').send(renderPost(cfg, post, [], { preview: note }));
    })().catch(next);
  });
  return router;
}

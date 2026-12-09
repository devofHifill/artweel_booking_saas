import type { Prisma, PrismaClient } from '@prisma/client';
import { slugify } from '../core/text';
import type {
  BlogActor,
  BlogAdminPost,
  BlogAdminStore,
  BlogAuditEvent,
  BlogAuthor,
  BlogCategory,
  BlogFaq,
  BlogPost,
  BlogPostSummary,
  BlogPostWrite,
  BlogStore,
  BlogTag,
} from '../core/types';

/**
 * BlogStore on Postgres through Prisma.
 *
 * Portable to any Prisma host that copies the blog models from
 * schema.prisma; it takes the client as a parameter and imports nothing else
 * from the application.
 */

const summarySelect = {
  id: true,
  slug: true,
  status: true,
  title: true,
  excerpt: true,
  publishedAt: true,
  updatedAt: true,
  readingMinutes: true,
  coverImageUrl: true,
  coverAlt: true,
  coverWidth: true,
  coverHeight: true,
  author: { select: { id: true, slug: true, name: true, role: true, location: true, bio: true, avatarUrl: true } },
  category: { select: { id: true, slug: true, name: true, description: true } },
  tags: { select: { tag: { select: { id: true, slug: true, name: true } } } },
} satisfies Prisma.BlogPostSelect;

const fullSelect = {
  ...summarySelect,
  contentHtml: true,
  ogImageUrl: true,
  seoTitle: true,
  metaDescription: true,
  socialTitle: true,
  socialDescription: true,
  canonicalUrl: true,
  noindex: true,
  nofollow: true,
  schemaJson: true,
  schemaMode: true,
  faqs: true,
} satisfies Prisma.BlogPostSelect;

type SummaryRow = Prisma.BlogPostGetPayload<{ select: typeof summarySelect }>;
type FullRow = Prisma.BlogPostGetPayload<{ select: typeof fullSelect }>;

function toSummary(row: SummaryRow): BlogPostSummary {
  return {
    id: row.id,
    slug: row.slug,
    status: row.status,
    title: row.title,
    excerpt: row.excerpt,
    publishedAt: row.publishedAt,
    updatedAt: row.updatedAt,
    readingMinutes: row.readingMinutes,
    author: row.author as BlogAuthor | null,
    category: row.category as BlogCategory | null,
    tags: row.tags.map((t) => t.tag as BlogTag).sort((a, b) => a.name.localeCompare(b.name)),
    cover: row.coverImageUrl
      ? { url: row.coverImageUrl, alt: row.coverAlt, width: row.coverWidth, height: row.coverHeight }
      : null,
  };
}

function toFaqs(value: Prisma.JsonValue): BlogFaq[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const q = (item as Record<string, unknown>).q;
      const a = (item as Record<string, unknown>).a;
      if (typeof q === 'string' && typeof a === 'string' && q.trim() && a.trim()) return [{ q, a }];
    }
    return [];
  });
}

function toPost(row: FullRow): BlogPost {
  return {
    ...toSummary(row),
    contentHtml: row.contentHtml,
    ogImageUrl: row.ogImageUrl,
    seoTitle: row.seoTitle,
    metaDescription: row.metaDescription,
    socialTitle: row.socialTitle,
    socialDescription: row.socialDescription,
    canonicalUrl: row.canonicalUrl,
    noindex: row.noindex,
    nofollow: row.nofollow,
    schemaJson: row.schemaJson,
    schemaMode: row.schemaMode,
    faqs: toFaqs(row.faqs),
  };
}

function published(now: Date): Prisma.BlogPostWhereInput {
  return { status: 'PUBLISHED', publishedAt: { lte: now } };
}

const newestFirst: Prisma.BlogPostOrderByWithRelationInput[] = [{ publishedAt: 'desc' }, { id: 'asc' }];

export function prismaBlogStore(prisma: PrismaClient): BlogStore {
  return {
    async listPublished(query, now) {
      const where: Prisma.BlogPostWhereInput = {
        ...published(now),
        ...(query.categoryId ? { categoryId: query.categoryId } : {}),
        ...(query.authorId ? { authorId: query.authorId } : {}),
        ...(query.tagId ? { tags: { some: { tagId: query.tagId } } } : {}),
      };
      const [rows, total] = await Promise.all([
        prisma.blogPost.findMany({
          where,
          select: summarySelect,
          orderBy: newestFirst,
          skip: (query.page - 1) * query.perPage,
          take: query.perPage,
        }),
        prisma.blogPost.count({ where }),
      ]);
      return { items: rows.map(toSummary), total };
    },

    async getPublishedBySlug(slug, now) {
      const row = await prisma.blogPost.findFirst({ where: { slug, ...published(now) }, select: fullSelect });
      return row ? toPost(row) : null;
    },

    async findRedirect(fromSlug) {
      const row = await prisma.blogRedirect.findUnique({
        where: { fromSlug },
        select: { post: { select: { slug: true } } },
      });
      return row?.post.slug ?? null;
    },

    async related(post, limit, now) {
      const picked: BlogPostSummary[] = [];
      const exclude = new Set([post.id]);
      const take = async (where: Prisma.BlogPostWhereInput) => {
        if (picked.length >= limit) return;
        const rows = await prisma.blogPost.findMany({
          where: { ...published(now), id: { notIn: [...exclude] }, ...where },
          select: summarySelect,
          orderBy: newestFirst,
          take: limit - picked.length,
        });
        for (const row of rows) {
          exclude.add(row.id);
          picked.push(toSummary(row));
        }
      };
      // Same category first, then shared tags, then simply the newest.
      if (post.category) await take({ categoryId: post.category.id });
      if (post.tags.length) await take({ tags: { some: { tagId: { in: post.tags.map((t) => t.id) } } } });
      await take({});
      return picked;
    },

    async getCategoryBySlug(slug) {
      return prisma.blogCategory.findUnique({
        where: { slug },
        select: { id: true, slug: true, name: true, description: true },
      });
    },

    async getTagBySlug(slug) {
      return prisma.blogTag.findUnique({ where: { slug }, select: { id: true, slug: true, name: true } });
    },

    async getAuthorBySlug(slug) {
      return prisma.blogAuthor.findUnique({
        where: { slug },
        select: { id: true, slug: true, name: true, role: true, location: true, bio: true, avatarUrl: true },
      });
    },

    async findAuthorRedirect(fromSlug) {
      const row = await prisma.blogAuthorRedirect.findUnique({
        where: { fromSlug },
        select: { author: { select: { slug: true } } },
      });
      return row?.author.slug ?? null;
    },

    async listActiveCategories(now) {
      return prisma.blogCategory.findMany({
        where: { posts: { some: published(now) } },
        select: { id: true, slug: true, name: true, description: true },
        orderBy: { name: 'asc' },
      });
    },

    async sitemap(now) {
      const posts = await prisma.blogPost.findMany({
        where: { ...published(now), noindex: false, canonicalUrl: null },
        select: { slug: true, updatedAt: true, categoryId: true, authorId: true },
        orderBy: newestFirst,
      });
      const latest = (key: 'categoryId' | 'authorId') => {
        const map = new Map<string, Date>();
        for (const p of posts) {
          const id = p[key];
          if (!id) continue;
          const prev = map.get(id);
          if (!prev || p.updatedAt > prev) map.set(id, p.updatedAt);
        }
        return map;
      };
      const catDates = latest('categoryId');
      const authorDates = latest('authorId');
      const [categories, authors] = await Promise.all([
        prisma.blogCategory.findMany({ where: { id: { in: [...catDates.keys()] } }, select: { id: true, slug: true } }),
        prisma.blogAuthor.findMany({ where: { id: { in: [...authorDates.keys()] } }, select: { id: true, slug: true } }),
      ]);
      return {
        posts: posts.map((p) => ({ slug: p.slug, updatedAt: p.updatedAt })),
        categories: categories.map((c) => ({ slug: c.slug, updatedAt: catDates.get(c.id)! })),
        authors: authors.map((a) => ({ slug: a.slug, updatedAt: authorDates.get(a.id)! })),
      };
    },
  };
}

// --- Admin (Phase 2) ---------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Postgres rejects a malformed uuid with an error; to the API it is simply "no such row". */
const isId = (value: string) => UUID.test(value);

const adminSelect = { ...fullSelect, createdAt: true, focusKeyword: true } satisfies Prisma.BlogPostSelect;

/** Revisions kept per post. */
const REVISIONS_KEPT = 20;
/** Saves by the same person within this window update one revision rather than adding one. */
const REVISION_WINDOW_MS = 10 * 60 * 1000;

type Tx = Prisma.TransactionClient;

export interface PrismaBlogAdminOptions {
  /** Called inside the write's transaction, so an action and its record commit together. */
  audit?: (tx: Tx, event: BlogAuditEvent) => Promise<void>;
}

function toAdminPost(row: Prisma.BlogPostGetPayload<{ select: typeof adminSelect }>): BlogAdminPost {
  return { ...toPost(row), createdAt: row.createdAt, focusKeyword: row.focusKeyword };
}

function scalars(data: BlogPostWrite) {
  return {
    title: data.title,
    slug: data.slug,
    excerpt: data.excerpt,
    contentHtml: data.contentHtml,
    readingMinutes: data.readingMinutes,
    authorId: data.authorId,
    categoryId: data.categoryId,
    coverImageUrl: data.cover?.url ?? null,
    coverAlt: data.cover?.alt ?? '',
    coverWidth: data.cover?.width ?? null,
    coverHeight: data.cover?.height ?? null,
    ogImageUrl: data.ogImageUrl,
    seoTitle: data.seoTitle,
    metaDescription: data.metaDescription,
    socialTitle: data.socialTitle,
    socialDescription: data.socialDescription,
    canonicalUrl: data.canonicalUrl,
    noindex: data.noindex,
    nofollow: data.nofollow,
    focusKeyword: data.focusKeyword,
    schemaJson: data.schemaJson,
    schemaMode: data.schemaMode,
    faqs: data.faqs as unknown as Prisma.InputJsonValue,
  };
}

async function tagIds(tx: Tx, names: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const name of names) {
    const slug = slugify(name);
    if (!slug) continue;
    const tag = await tx.blogTag.upsert({ where: { slug }, create: { slug, name }, update: {}, select: { id: true } });
    ids.push(tag.id);
  }
  return [...new Set(ids)];
}

/**
 * `separate`: always a new revision, never folded into the latest one. A
 * restore uses it — folding would overwrite the version being restored away
 * from, which is exactly the one someone may want back.
 */
async function writeRevision(
  tx: Tx,
  postId: string,
  title: string,
  contentHtml: string,
  actor: BlogActor,
  now: Date,
  separate = false,
) {
  const latest = await tx.blogRevision.findFirst({ where: { postId }, orderBy: { createdAt: 'desc' } });
  if (latest && latest.title === title && latest.contentHtml === contentHtml) return;
  if (
    !separate &&
    latest &&
    latest.savedByUserId === actor.userId &&
    now.getTime() - latest.createdAt.getTime() < REVISION_WINDOW_MS
  ) {
    await tx.blogRevision.update({ where: { id: latest.id }, data: { title, contentHtml } });
    return;
  }
  await tx.blogRevision.create({
    data: { postId, title, contentHtml, savedByUserId: actor.userId, savedByEmail: actor.email },
  });
  const old = await tx.blogRevision.findMany({
    where: { postId },
    orderBy: { createdAt: 'desc' },
    skip: REVISIONS_KEPT,
    select: { id: true },
  });
  if (old.length) await tx.blogRevision.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
}

export function prismaBlogAdminStore(prisma: PrismaClient, opts: PrismaBlogAdminOptions = {}): BlogAdminStore {
  const audit = async (tx: Tx, event: BlogAuditEvent) => {
    if (opts.audit) await opts.audit(tx, event);
  };

  const authorSelect = { id: true, slug: true, name: true, role: true, location: true, bio: true, avatarUrl: true } as const;
  const categorySelect = { id: true, slug: true, name: true, description: true } as const;

  return {
    async list(query, now) {
      const where: Prisma.BlogPostWhereInput = {};
      switch (query.status) {
        case 'DRAFT':
        case 'ARCHIVED':
          where.status = query.status;
          break;
        case 'PUBLISHED':
          where.status = 'PUBLISHED';
          break;
        case 'LIVE':
          Object.assign(where, published(now));
          break;
        case 'SCHEDULED':
          Object.assign(where, { status: 'PUBLISHED', publishedAt: { gt: now } });
          break;
      }
      if (query.q) {
        where.OR = [
          { title: { contains: query.q, mode: 'insensitive' } },
          { slug: { contains: query.q, mode: 'insensitive' } },
        ];
      }
      if (query.categoryId) where.categoryId = isId(query.categoryId) ? query.categoryId : '00000000-0000-0000-0000-000000000000';
      if (query.authorId) where.authorId = isId(query.authorId) ? query.authorId : '00000000-0000-0000-0000-000000000000';
      const [rows, total] = await Promise.all([
        prisma.blogPost.findMany({
          where,
          select: summarySelect,
          orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
          skip: (query.page - 1) * query.perPage,
          take: query.perPage,
        }),
        prisma.blogPost.count({ where }),
      ]);
      return { items: rows.map(toSummary), total };
    },

    async get(id) {
      if (!isId(id)) return null;
      const row = await prisma.blogPost.findUnique({ where: { id }, select: adminSelect });
      return row ? toAdminPost(row) : null;
    },

    async slugTaken(slug, exceptPostId) {
      const other = exceptPostId && isId(exceptPostId) ? { not: exceptPostId } : undefined;
      const [post, redirect] = await Promise.all([
        prisma.blogPost.findFirst({ where: { slug, ...(other ? { id: other } : {}) }, select: { id: true } }),
        prisma.blogRedirect.findFirst({ where: { fromSlug: slug, ...(other ? { postId: other } : {}) }, select: { id: true } }),
      ]);
      return !!post || !!redirect;
    },

    async create(data, actor) {
      return prisma.$transaction(async (tx) => {
        const ids = await tagIds(tx, data.tags);
        const row = await tx.blogPost.create({
          data: { ...scalars(data), status: 'DRAFT', tags: { create: ids.map((tagId) => ({ tagId })) } },
          select: adminSelect,
        });
        await writeRevision(tx, row.id, data.title, data.contentHtml, actor, new Date());
        await audit(tx, { actor, action: 'blog.post.create', targetId: row.id, metadata: { slug: row.slug, title: row.title } });
        return toAdminPost(row);
      });
    },

    async update(id, data, actor, o) {
      return prisma.$transaction(async (tx) => {
        const changed = await tx.blogPost.updateMany({
          where: { id, ...(o.expectedUpdatedAt ? { updatedAt: o.expectedUpdatedAt } : {}) },
          data: scalars(data),
        });
        if (changed.count === 0) return 'stale' as const;

        const ids = await tagIds(tx, data.tags);
        await tx.blogPostTag.deleteMany({ where: { postId: id } });
        if (ids.length) await tx.blogPostTag.createMany({ data: ids.map((tagId) => ({ postId: id, tagId })) });

        // Renamed back to an old address: that address is the post's again, not a redirect.
        await tx.blogRedirect.deleteMany({ where: { fromSlug: data.slug, postId: id } });
        if (o.redirectFrom) {
          await tx.blogRedirect.upsert({
            where: { fromSlug: o.redirectFrom },
            create: { fromSlug: o.redirectFrom, postId: id },
            update: { postId: id },
          });
        }

        await writeRevision(tx, id, data.title, data.contentHtml, actor, new Date(), o.action === 'blog.post.restore_revision');
        await audit(tx, {
          actor,
          action: o.action ?? 'blog.post.update',
          targetId: id,
          metadata: { ...(o.metadata ?? {}), ...(o.redirectFrom ? { redirectFrom: o.redirectFrom, slug: data.slug } : {}) },
        });
        return toAdminPost(await tx.blogPost.findUniqueOrThrow({ where: { id }, select: adminSelect }));
      });
    },

    async setStatus(id, status, publishedAt, actor, action) {
      return prisma.$transaction(async (tx) => {
        const before = await tx.blogPost.findUniqueOrThrow({ where: { id }, select: { status: true, publishedAt: true } });
        const row = await tx.blogPost.update({ where: { id }, data: { status, publishedAt }, select: adminSelect });
        await audit(tx, {
          actor,
          action,
          targetId: id,
          metadata: {
            slug: row.slug,
            before: { status: before.status, publishedAt: before.publishedAt?.toISOString() ?? null },
            after: { status, publishedAt: publishedAt?.toISOString() ?? null },
          },
        });
        return toAdminPost(row);
      });
    },

    async remove(id, actor) {
      await prisma.$transaction(async (tx) => {
        const row = await tx.blogPost.delete({ where: { id }, select: { slug: true, title: true } });
        await audit(tx, { actor, action: 'blog.post.delete', targetId: id, metadata: row });
      });
    },

    async revisions(postId) {
      if (!isId(postId)) return [];
      return prisma.blogRevision.findMany({
        where: { postId },
        orderBy: { createdAt: 'desc' },
        select: { id: true, title: true, savedByEmail: true, createdAt: true },
      });
    },

    async revision(postId, revisionId) {
      if (!isId(postId) || !isId(revisionId)) return null;
      return prisma.blogRevision.findFirst({
        where: { id: revisionId, postId },
        select: { title: true, contentHtml: true },
      });
    },

    async listAuthors() {
      const rows = await prisma.blogAuthor.findMany({
        select: { ...authorSelect, _count: { select: { posts: true } } },
        orderBy: { name: 'asc' },
      });
      return rows.map(({ _count, ...a }) => ({ ...a, postCount: _count.posts }));
    },

    async createAuthor(data, actor) {
      return prisma.$transaction(async (tx) => {
        const row = await tx.blogAuthor.create({ data, select: authorSelect });
        await audit(tx, { actor, action: 'blog.author.create', targetId: row.id, metadata: { name: row.name } });
        return row;
      });
    },

    async updateAuthor(id, data, actor) {
      if (!isId(id)) return null;
      return prisma.$transaction(async (tx) => {
        const found = await tx.blogAuthor.findUnique({ where: { id }, select: { id: true, slug: true } });
        if (!found) return null;
        const row = await tx.blogAuthor.update({ where: { id }, data, select: authorSelect });

        // A renamed author page keeps its old address working. Unlike a post
        // there is no draft state to check: an author page is public as soon
        // as the author has a published post, and nothing links to the slug of
        // one who has none.
        //
        // Renamed back to an old address: that address is the author's again,
        // not a redirect to itself.
        await tx.blogAuthorRedirect.deleteMany({ where: { fromSlug: row.slug } });
        if (found.slug !== row.slug) {
          await tx.blogAuthorRedirect.upsert({
            where: { fromSlug: found.slug },
            create: { fromSlug: found.slug, authorId: id },
            update: { authorId: id },
          });
        }

        await audit(tx, {
          actor,
          action: 'blog.author.update',
          targetId: id,
          metadata: {
            name: row.name,
            ...(found.slug !== row.slug ? { redirectFrom: found.slug, slug: row.slug } : {}),
          },
        });
        return row;
      });
    },

    async removeAuthor(id, actor) {
      if (!isId(id)) return false;
      return prisma.$transaction(async (tx) => {
        const gone = await tx.blogAuthor.deleteMany({ where: { id } });
        if (gone.count) await audit(tx, { actor, action: 'blog.author.delete', targetId: id });
        return gone.count > 0;
      });
    },

    async listCategories() {
      const rows = await prisma.blogCategory.findMany({
        select: { ...categorySelect, _count: { select: { posts: true } } },
        orderBy: { name: 'asc' },
      });
      return rows.map(({ _count, ...c }) => ({ ...c, postCount: _count.posts }));
    },

    async createCategory(data, actor) {
      return prisma.$transaction(async (tx) => {
        const row = await tx.blogCategory.create({ data, select: categorySelect });
        await audit(tx, { actor, action: 'blog.category.create', targetId: row.id, metadata: { name: row.name } });
        return row;
      });
    },

    async updateCategory(id, data, actor) {
      if (!isId(id)) return null;
      return prisma.$transaction(async (tx) => {
        const found = await tx.blogCategory.findUnique({ where: { id }, select: { id: true } });
        if (!found) return null;
        const row = await tx.blogCategory.update({ where: { id }, data, select: categorySelect });
        await audit(tx, { actor, action: 'blog.category.update', targetId: id, metadata: { name: row.name } });
        return row;
      });
    },

    async removeCategory(id, actor) {
      if (!isId(id)) return false;
      return prisma.$transaction(async (tx) => {
        const gone = await tx.blogCategory.deleteMany({ where: { id } });
        if (gone.count) await audit(tx, { actor, action: 'blog.category.delete', targetId: id });
        return gone.count > 0;
      });
    },

    async listTags() {
      const rows = await prisma.blogTag.findMany({
        select: { id: true, slug: true, name: true, _count: { select: { posts: true } } },
        orderBy: { name: 'asc' },
      });
      return rows.map(({ _count, ...t }) => ({ ...t, postCount: _count.posts }));
    },

    async authorSlugTaken(slug, exceptId) {
      const row = await prisma.blogAuthor.findFirst({
        where: { slug, ...(exceptId && isId(exceptId) ? { id: { not: exceptId } } : {}) },
        select: { id: true },
      });
      return !!row;
    },

    async categorySlugTaken(slug, exceptId) {
      const row = await prisma.blogCategory.findFirst({
        where: { slug, ...(exceptId && isId(exceptId) ? { id: { not: exceptId } } : {}) },
        select: { id: true },
      });
      return !!row;
    },
  };
}

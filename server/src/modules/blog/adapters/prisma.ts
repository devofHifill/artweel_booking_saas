import type { Prisma, PrismaClient } from '@prisma/client';
import type {
  BlogAuthor,
  BlogCategory,
  BlogFaq,
  BlogPost,
  BlogPostSummary,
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
  author: { select: { id: true, slug: true, name: true, role: true, bio: true, avatarUrl: true } },
  category: { select: { id: true, slug: true, name: true, description: true } },
  tags: { select: { tag: { select: { id: true, slug: true, name: true } } } },
} satisfies Prisma.BlogPostSelect;

const fullSelect = {
  ...summarySelect,
  contentHtml: true,
  ogImageUrl: true,
  seoTitle: true,
  metaDescription: true,
  canonicalUrl: true,
  noindex: true,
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
    canonicalUrl: row.canonicalUrl,
    noindex: row.noindex,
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
        select: { id: true, slug: true, name: true, role: true, bio: true, avatarUrl: true },
      });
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

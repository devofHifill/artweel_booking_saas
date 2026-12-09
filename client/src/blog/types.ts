/**
 * Shapes the blog admin API (/api/blog-admin) returns. Dates arrive as ISO
 * strings. Mirrors server/src/modules/blog/core/types.ts.
 */

export type BlogRole = 'WRITER' | 'EDITOR';
export type PostState = 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'ARCHIVED';

/** EXTEND: custom blocks replace the generated block of the same @type. */
export type SchemaMode = 'EXTEND' | 'REPLACE';

export type BlogMe = {
  role: BlogRole;
  email: string;
  blog: { basePath: string; url: string; title: string; siteName: string };
  ctaBlocks: { key: string; label: string }[];
};

export type BlogAuthor = {
  id: string;
  slug: string;
  name: string;
  role: string;
  location: string;
  bio: string;
  avatarUrl: string | null;
  postCount?: number;
};

export type BlogCategory = {
  id: string;
  slug: string;
  name: string;
  description: string;
  postCount?: number;
};

export type BlogTag = { id: string; slug: string; name: string; postCount?: number };

export type BlogImage = {
  url: string;
  alt: string;
  width: number | null;
  height: number | null;
};

export type BlogFaq = { q: string; a: string };

export type PostSummary = {
  id: string;
  slug: string;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  state: PostState;
  title: string;
  excerpt: string;
  publishedAt: string | null;
  updatedAt: string;
  readingMinutes: number;
  author: BlogAuthor | null;
  category: BlogCategory | null;
  tags: BlogTag[];
  cover: BlogImage | null;
};

export type Post = PostSummary & {
  contentHtml: string;
  ogImageUrl: string | null;
  seoTitle: string;
  metaDescription: string;
  socialTitle: string;
  socialDescription: string;
  canonicalUrl: string | null;
  noindex: boolean;
  nofollow: boolean;
  focusKeyword: string;
  schemaJson: string;
  schemaMode: SchemaMode;
  faqs: BlogFaq[];
  createdAt: string;
  url: string;
  isLive: boolean;
};

/** The fields the editor sends on save. */
export type PostDraft = {
  title: string;
  slug: string;
  excerpt: string;
  contentHtml: string;
  authorId: string | null;
  categoryId: string | null;
  tags: string[];
  cover: BlogImage | null;
  ogImageUrl: string | null;
  seoTitle: string;
  metaDescription: string;
  socialTitle: string;
  socialDescription: string;
  canonicalUrl: string | null;
  noindex: boolean;
  nofollow: boolean;
  focusKeyword: string;
  schemaJson: string;
  schemaMode: SchemaMode;
  faqs: BlogFaq[];
};

export type Revision = {
  id: string;
  title: string;
  savedByEmail: string;
  createdAt: string;
};

export type UploadedImage = { url: string; width: number; height: number };

export const STATE_LABEL: Record<PostState, string> = {
  DRAFT: 'Draft',
  SCHEDULED: 'Scheduled',
  PUBLISHED: 'Live',
  ARCHIVED: 'Archived',
};

export function draftOf(post: Post): PostDraft {
  return {
    title: post.title,
    slug: post.slug,
    excerpt: post.excerpt,
    contentHtml: post.contentHtml,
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

export function shortDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function dateTime(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** Lowercase, hyphenated, ASCII — the same rule the server applies. */
export function slugify(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '');
}

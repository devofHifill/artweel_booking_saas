/**
 * fdg-blog core — the contract between the portable blog and its host.
 *
 * Nothing in core/ imports from the host application. A host provides a
 * BlogStore (where posts live) and a BlogConfig (how pages are wrapped, where
 * the site lives, what the calls to action are), and gets the public pages,
 * the feed and the sitemap entries back. See BLOG-PLAN.md.
 */

import type { BlogSchemaMode } from './schema';

export type { BlogSchemaMode };

export type BlogPostStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';

export interface BlogAuthor {
  id: string;
  slug: string;
  name: string;
  role: string;
  /** Free text as typed, e.g. "Kolkata, West Bengal". Empty renders nothing. */
  location: string;
  bio: string;
  avatarUrl: string | null;
}

export interface BlogCategory {
  id: string;
  slug: string;
  name: string;
  description: string;
}

export interface BlogTag {
  id: string;
  slug: string;
  name: string;
}

export interface BlogFaq {
  q: string;
  a: string;
}

export interface BlogImage {
  url: string;
  alt: string;
  width: number | null;
  height: number | null;
}

/** What a listing needs. No body, so listings stay cheap. */
export interface BlogPostSummary {
  id: string;
  slug: string;
  status: BlogPostStatus;
  title: string;
  excerpt: string;
  publishedAt: Date | null;
  updatedAt: Date;
  readingMinutes: number;
  author: BlogAuthor | null;
  category: BlogCategory | null;
  tags: BlogTag[];
  cover: BlogImage | null;
}

export interface BlogPost extends BlogPostSummary {
  contentHtml: string;
  ogImageUrl: string | null;
  seoTitle: string;
  metaDescription: string;
  /** Override for the share card. Empty falls back to the SEO title. */
  socialTitle: string;
  /** Override for the share card. Empty falls back to the meta description. */
  socialDescription: string;
  canonicalUrl: string | null;
  noindex: boolean;
  nofollow: boolean;
  /**
   * Hand-written JSON-LD, as typed. On BlogPost (not only the admin type)
   * because the page renders it. Unparsed text: the renderer reads it through
   * core/schema.ts, which never throws and falls back to the generated blocks.
   */
  schemaJson: string;
  schemaMode: BlogSchemaMode;
  faqs: BlogFaq[];
}

export interface BlogListQuery {
  /** 1-based. */
  page: number;
  perPage: number;
  categoryId?: string;
  tagId?: string;
  authorId?: string;
}

export interface BlogList {
  items: BlogPostSummary[];
  total: number;
}

export interface BlogSitemapRow {
  slug: string;
  updatedAt: Date;
}

/**
 * Where posts live. One implementation per database (adapters/), and every
 * implementation must pass core/contract.ts.
 *
 * "Published" always means status PUBLISHED and publishedAt <= now. `now` is
 * passed in rather than read inside, so scheduling is testable and the store
 * never disagrees with the router about what time it is.
 */
export interface BlogStore {
  listPublished(query: BlogListQuery, now: Date): Promise<BlogList>;
  getPublishedBySlug(slug: string, now: Date): Promise<BlogPost | null>;
  /** The CURRENT slug of the post an old slug belonged to, or null. */
  findRedirect(fromSlug: string): Promise<string | null>;
  related(post: BlogPostSummary, limit: number, now: Date): Promise<BlogPostSummary[]>;

  getCategoryBySlug(slug: string): Promise<BlogCategory | null>;
  getTagBySlug(slug: string): Promise<BlogTag | null>;
  getAuthorBySlug(slug: string): Promise<BlogAuthor | null>;
  /** The CURRENT slug of the author an old author slug belonged to, or null. */
  findAuthorRedirect(fromSlug: string): Promise<string | null>;
  /** Categories with at least one published post, for navigation. */
  listActiveCategories(now: Date): Promise<BlogCategory[]>;

  sitemap(now: Date): Promise<{
    posts: BlogSitemapRow[];
    categories: BlogSitemapRow[];
    authors: BlogSitemapRow[];
  }>;
}

/** What the host's layout receives for every blog page. */
export interface BlogLayoutInput {
  /** Everything for <head> except charset/viewport/fonts/CSS: title, meta, canonical, OG, JSON-LD. */
  headTags: string;
  /** The blog's own stylesheet. The host decides where it goes. */
  css: string;
  /** The page's main content, to sit between the host's header and footer. */
  body: string;
  /**
   * True for a draft preview behind a signed link, which the blog already
   * renders noindex. The host should leave analytics, tag managers and
   * anything else that counts a visit out of it: nobody but the author can
   * reach the page, so every hit is the desk looking at its own work.
   */
  preview?: boolean;
}

export interface BlogConfig {
  /** Absolute site origin, no trailing slash: https://bookaihub.com */
  baseUrl: string;
  /** Where the blog is mounted: '/blog'. */
  basePath: string;
  siteName: string;
  blogTitle: string;
  blogDescription: string;
  /** BCP 47, for dates and <html lang>: 'en-US'. */
  locale: string;
  perPage: number;
  store: BlogStore;
  /** Wraps a blog page in the host site's header, footer and styles. */
  layout(input: BlogLayoutInput): string;
  /**
   * Named calls to action an editor can drop into a post
   * (`<div data-cta="start-trial"></div>`). Trusted host HTML.
   */
  ctaBlocks: Record<string, { label: string; html: () => string }>;
  /** Shown after every post. Trusted host HTML, or '' for none. */
  postFooterCta: () => string;
  /** For JSON-LD `publisher`. */
  publisher: { name: string; logoUrl: string };
  /** Analytics hook; must never throw or delay the page. */
  onView?: (path: string, referrer: string | undefined, source: string | undefined) => void;
  /** Injected so tests can move time; defaults to new Date(). */
  now?: () => Date;
  /** Responsive `srcset` for an image URL the host stores, or null. */
  imageSrcset?: (url: string) => string | null;
  /**
   * The image to give social networks for a post's image URL: ideally a
   * 1200x630 JPEG (some networks still skip WebP). Null = use the URL as is.
   */
  socialImage?: (url: string) => { url: string; width: number; height: number } | null;
  /** The share image for pages with none of their own: the index, archives, image-less posts. */
  defaultSocialImage?: { url: string; width: number; height: number; alt: string };
}

// --- Admin (Phase 2) ---------------------------------------------------------

/**
 * WRITER: drafts only — create, edit while DRAFT, preview, upload images.
 * EDITOR: everything, including publishing and authors/categories.
 */
export type BlogRole = 'WRITER' | 'EDITOR';

/** Who is acting. Resolved by the host from its own login. */
export interface BlogActor {
  userId: string;
  email: string;
  role: BlogRole;
}

/** A post as the editor sees it: everything, whatever its status. */
export interface BlogAdminPost extends BlogPost {
  createdAt: Date;
  /** Editorial guidance. Deliberately absent from BlogPost: nothing renders it. */
  focusKeyword: string;
}

/** What a save writes. Already validated, sanitised and measured by the router. */
export interface BlogPostWrite {
  title: string;
  slug: string;
  excerpt: string;
  contentHtml: string;
  readingMinutes: number;
  authorId: string | null;
  categoryId: string | null;
  /** Tag NAMES; the store finds or creates each by its slug. */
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
  schemaMode: BlogSchemaMode;
  faqs: BlogFaq[];
}

export type BlogAdminStatusFilter = BlogPostStatus | 'SCHEDULED' | 'LIVE';

export interface BlogAdminListQuery {
  page: number;
  perPage: number;
  status?: BlogAdminStatusFilter;
  q?: string;
  categoryId?: string;
  authorId?: string;
}

export interface BlogRevisionSummary {
  id: string;
  title: string;
  savedByEmail: string;
  createdAt: Date;
}

/** Something worth an audit row. The host decides where it goes. */
export interface BlogAuditEvent {
  actor: BlogActor;
  action:
    | 'blog.post.create'
    | 'blog.post.update'
    | 'blog.post.publish'
    | 'blog.post.unpublish'
    | 'blog.post.archive'
    | 'blog.post.delete'
    | 'blog.post.restore_revision'
    | 'blog.author.create'
    | 'blog.author.update'
    | 'blog.author.delete'
    | 'blog.category.create'
    | 'blog.category.update'
    | 'blog.category.delete';
  targetId: string;
  metadata?: Record<string, unknown>;
}

export interface BlogAuthorWrite {
  slug: string;
  name: string;
  role: string;
  location: string;
  bio: string;
  avatarUrl: string | null;
}

export interface BlogCategoryWrite {
  slug: string;
  name: string;
  description: string;
}

/**
 * Write side of the store. Every method that changes something takes the
 * actor so the adapter can record the audit event in the SAME transaction.
 */
export interface BlogAdminStore {
  list(query: BlogAdminListQuery, now: Date): Promise<{ items: BlogPostSummary[]; total: number }>;
  get(id: string): Promise<BlogAdminPost | null>;
  /** True if `slug` is another post's slug or another post's old slug. */
  slugTaken(slug: string, exceptPostId?: string): Promise<boolean>;

  create(data: BlogPostWrite, actor: BlogActor): Promise<BlogAdminPost>;
  /**
   * Saves `data`. If `expectedUpdatedAt` is given and the row has changed
   * since, nothing is written and 'stale' is returned. If `redirectFrom` is
   * given, that old slug starts redirecting to this post. A change to the
   * title or body writes a revision (20 kept).
   */
  update(
    id: string,
    data: BlogPostWrite,
    actor: BlogActor,
    opts: { expectedUpdatedAt?: Date; redirectFrom?: string | null; action?: BlogAuditEvent['action']; metadata?: Record<string, unknown> },
  ): Promise<BlogAdminPost | 'stale'>;
  setStatus(
    id: string,
    status: BlogPostStatus,
    publishedAt: Date | null,
    actor: BlogActor,
    action: BlogAuditEvent['action'],
  ): Promise<BlogAdminPost>;
  remove(id: string, actor: BlogActor): Promise<void>;

  revisions(postId: string): Promise<BlogRevisionSummary[]>;
  revision(postId: string, revisionId: string): Promise<{ title: string; contentHtml: string } | null>;

  listAuthors(): Promise<(BlogAuthor & { postCount: number })[]>;
  createAuthor(data: BlogAuthorWrite, actor: BlogActor): Promise<BlogAuthor>;
  updateAuthor(id: string, data: BlogAuthorWrite, actor: BlogActor): Promise<BlogAuthor | null>;
  removeAuthor(id: string, actor: BlogActor): Promise<boolean>;

  listCategories(): Promise<(BlogCategory & { postCount: number })[]>;
  createCategory(data: BlogCategoryWrite, actor: BlogActor): Promise<BlogCategory>;
  updateCategory(id: string, data: BlogCategoryWrite, actor: BlogActor): Promise<BlogCategory | null>;
  removeCategory(id: string, actor: BlogActor): Promise<boolean>;

  listTags(): Promise<(BlogTag & { postCount: number })[]>;
  authorSlugTaken(slug: string, exceptId?: string): Promise<boolean>;
  categorySlugTaken(slug: string, exceptId?: string): Promise<boolean>;
}

export interface BlogUploadedImage {
  url: string;
  width: number;
  height: number;
}

/** What a host supplies to switch the admin API on. */
export interface BlogAdminConfig {
  store: BlogAdminStore;
  /** Who is calling, from the host's own login; null = not allowed in. */
  resolveActor(req: import('express').Request): Promise<BlogActor | null>;
  /**
   * The error the host's error handler renders. `details` is per-field
   * validation messages.
   */
  error(status: number, code: string, message: string, details?: { field: string; message: string }[]): Error;
  /** What an outsider gets: the host's ordinary 404, so the API's existence is not confirmed. */
  notFound: import('express').RequestHandler;
  media: {
    /** Parse the upload from the request, process and store it. Throws a host error on bad input. */
    upload(req: import('express').Request): Promise<BlogUploadedImage>;
    /** Uploaded blog images, newest first. */
    list(): Promise<BlogUploadedImage[]>;
  };
  /** HMAC key for preview links. Long, random, server-side only. */
  previewSecret: string;
  /** How long a preview link works. */
  previewTtlMs: number;
}

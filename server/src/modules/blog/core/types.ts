/**
 * fdg-blog core — the contract between the portable blog and its host.
 *
 * Nothing in core/ imports from the host application. A host provides a
 * BlogStore (where posts live) and a BlogConfig (how pages are wrapped, where
 * the site lives, what the calls to action are), and gets the public pages,
 * the feed and the sitemap entries back. See BLOG-PLAN.md.
 */

export type BlogPostStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';

export interface BlogAuthor {
  id: string;
  slug: string;
  name: string;
  role: string;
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
  canonicalUrl: string | null;
  noindex: boolean;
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
}

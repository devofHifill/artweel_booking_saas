import { blogUrl } from './seo';
import { escapeHtml } from './text';
import type { BlogConfig, BlogPostSummary, BlogStore } from './types';

/** RSS 2.0 of the newest posts. Feed readers and some aggregators still use it. */
export function renderFeed(cfg: BlogConfig, posts: BlogPostSummary[]): string {
  const items = posts
    .map((post) => {
      const url = blogUrl(cfg, `/${post.slug}`);
      return `  <item>
    <title>${escapeHtml(post.title)}</title>
    <link>${escapeHtml(url)}</link>
    <guid isPermaLink="true">${escapeHtml(url)}</guid>
    ${post.publishedAt ? `<pubDate>${post.publishedAt.toUTCString()}</pubDate>` : ''}
    ${post.author ? `<dc:creator>${escapeHtml(post.author.name)}</dc:creator>` : ''}
    ${post.category ? `<category>${escapeHtml(post.category.name)}</category>` : ''}
    <description>${escapeHtml(post.excerpt)}</description>
  </item>`;
    })
    .join('\n');

  const newest = posts[0]?.publishedAt ?? null;
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
  <title>${escapeHtml(`${cfg.blogTitle} | ${cfg.siteName}`)}</title>
  <link>${escapeHtml(blogUrl(cfg))}</link>
  <atom:link href="${escapeHtml(blogUrl(cfg, '/feed.xml'))}" rel="self" type="application/rss+xml"/>
  <description>${escapeHtml(cfg.blogDescription)}</description>
  <language>${escapeHtml(cfg.locale.toLowerCase())}</language>
  ${newest ? `<lastBuildDate>${newest.toUTCString()}</lastBuildDate>` : ''}
${items}
</channel>
</rss>`;
}

export interface SitemapEntry {
  loc: string;
  lastmod?: Date;
  priority: string;
}

/**
 * The blog's rows for the host's sitemap.xml. The host merges them into its
 * own sitemap rather than the blog publishing a second one.
 * Tag pages are left out: they are noindex.
 */
export async function blogSitemapEntries(cfg: BlogConfig, store: BlogStore, now: Date): Promise<SitemapEntry[]> {
  const { posts, categories, authors } = await store.sitemap(now);
  const newest = posts.reduce<Date | undefined>(
    (max, p) => (!max || p.updatedAt > max ? p.updatedAt : max),
    undefined,
  );
  return [
    { loc: blogUrl(cfg), lastmod: newest, priority: '0.7' },
    ...posts.map((p) => ({ loc: blogUrl(cfg, `/${p.slug}`), lastmod: p.updatedAt, priority: '0.6' })),
    ...categories.map((c) => ({ loc: blogUrl(cfg, `/category/${c.slug}`), lastmod: c.updatedAt, priority: '0.5' })),
    ...authors.map((a) => ({ loc: blogUrl(cfg, `/author/${a.slug}`), lastmod: a.updatedAt, priority: '0.3' })),
  ];
}

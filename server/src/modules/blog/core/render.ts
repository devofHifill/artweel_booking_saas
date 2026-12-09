import { sanitizePostHtml } from './sanitize';
import { escapeHtml, formatDate, slugify, textOf, truncate } from './text';
import { BLOG_CSS } from './style';
import { absoluteUrl, blogLd, blogUrl, breadcrumbLd, faqLd, headTags, postLd } from './seo';
import { mergeSchema } from './schema';
import type {
  BlogAuthor,
  BlogCategory,
  BlogConfig,
  BlogPost,
  BlogPostSummary,
  BlogTag,
} from './types';

/**
 * The blog's pages, as complete HTML documents (via the host's layout).
 *
 * Everything here is server-rendered and works without JavaScript: a blog is
 * read by crawlers first and people second.
 */

const DESC_MAX = 158;

function description(text: string): string {
  return truncate(text.replace(/\s+/g, ' ').trim(), DESC_MAX);
}

function page(cfg: BlogConfig, head: string, body: string, preview = false): string {
  return cfg.layout({ headTags: head, css: BLOG_CSS, body, preview });
}

// --- Pieces -----------------------------------------------------------------

function dateHtml(cfg: BlogConfig, date: Date | null): string {
  if (!date) return '';
  return `<time datetime="${date.toISOString()}">${escapeHtml(formatDate(date, cfg.locale))}</time>`;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('');
}

function avatar(author: BlogAuthor, size: 'sm' | 'lg'): string {
  return author.avatarUrl
    ? `<img class="blog-avatar ${size}" src="${escapeHtml(author.avatarUrl)}" alt="" width="${size === 'lg' ? 64 : 32}" height="${size === 'lg' ? 64 : 32}" loading="lazy">`
    : `<span class="blog-avatar ${size}" aria-hidden="true">${escapeHtml(initials(author.name))}</span>`;
}

function coverImg(cfg: BlogConfig, post: BlogPostSummary, sizes: string, eager = false): string {
  if (!post.cover) return '';
  const dims =
    post.cover.width && post.cover.height ? ` width="${post.cover.width}" height="${post.cover.height}"` : '';
  const srcset = cfg.imageSrcset?.(post.cover.url);
  return `<img src="${escapeHtml(post.cover.url)}"${srcset ? ` srcset="${escapeHtml(srcset)}" sizes="${sizes}"` : ''} alt="${escapeHtml(post.cover.alt)}"${dims} ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">`;
}

function card(cfg: BlogConfig, post: BlogPostSummary, featured = false): string {
  const href = `${cfg.basePath}/${post.slug}`;
  return `<article class="blog-card${featured ? ' featured' : ''}">
  <a class="blog-card-media${post.cover ? '' : ' empty'}" href="${href}" tabindex="-1" aria-hidden="true">${coverImg(cfg, post, featured ? '(max-width: 900px) 100vw, 60vw' : '(max-width: 900px) 100vw, 33vw', featured) || `<span class="blog-card-ph">${escapeHtml(post.category?.name ?? cfg.siteName)}</span>`}</a>
  <div class="blog-card-body">
    ${post.category ? `<a class="blog-kicker" href="${cfg.basePath}/category/${post.category.slug}">${escapeHtml(post.category.name)}</a>` : ''}
    <h${featured ? 2 : 3} class="blog-card-title"><a href="${href}">${escapeHtml(post.title)}</a></h${featured ? 2 : 3}>
    ${post.excerpt ? `<p class="blog-card-excerpt">${escapeHtml(post.excerpt)}</p>` : ''}
    <p class="blog-meta">${post.author ? `<span>${escapeHtml(post.author.name)}</span>` : ''}${dateHtml(cfg, post.publishedAt)}<span>${post.readingMinutes} min read</span></p>
  </div>
</article>`;
}

function categoryNav(cfg: BlogConfig, categories: BlogCategory[], active?: string): string {
  if (!categories.length) return '';
  const links = [
    `<a href="${cfg.basePath}"${active ? '' : ' aria-current="page"'}>All posts</a>`,
    ...categories.map(
      (c) =>
        `<a href="${cfg.basePath}/category/${c.slug}"${active === c.slug ? ' aria-current="page"' : ''}>${escapeHtml(c.name)}</a>`,
    ),
  ];
  return `<nav class="blog-cats" aria-label="Blog categories">${links.join('')}</nav>`;
}

function pagination(base: string, pageNo: number, pages: number): string {
  if (pages <= 1) return '';
  const href = (n: number) => (n === 1 ? base : `${base}?page=${n}`);
  return `<nav class="blog-pages" aria-label="Pagination">
  ${pageNo > 1 ? `<a href="${href(pageNo - 1)}" rel="prev">← Newer</a>` : '<span></span>'}
  <span class="blog-pages-n">Page ${pageNo} of ${pages}</span>
  ${pageNo < pages ? `<a href="${href(pageNo + 1)}" rel="next">Older →</a>` : '<span></span>'}
</nav>`;
}

function hero(label: string, title: string, lede: string, extra = '', meta = ''): string {
  return `<header class="blog-hero">
  <div class="blog-wrap">
    <span class="blog-label">${escapeHtml(label)}</span>
    <h1 class="blog-h1">${escapeHtml(title)}</h1>
    ${meta}
    ${lede ? `<p class="blog-lede">${escapeHtml(lede)}</p>` : ''}
    ${extra}
  </div>
</header>`;
}

function grid(cfg: BlogConfig, posts: BlogPostSummary[], featureFirst: boolean): string {
  if (!posts.length) {
    return `<p class="blog-empty">No posts here yet. Check back soon.</p>`;
  }
  const [first, ...rest] = posts;
  if (featureFirst && first) {
    return `${card(cfg, first, true)}${rest.length ? `<div class="blog-grid">${rest.map((p) => card(cfg, p)).join('')}</div>` : ''}`;
  }
  return `<div class="blog-grid">${posts.map((p) => card(cfg, p)).join('')}</div>`;
}

// --- Body processing -----------------------------------------------------------

/**
 * Sanitise again, give every H2 an id for the contents list, swap CTA
 * placeholders for the host's HTML, and wrap tables and embeds so they scroll
 * or scale on a phone instead of widening the page.
 */
export function processBody(cfg: BlogConfig, html: string): { html: string; toc: { id: string; text: string }[] } {
  const toc: { id: string; text: string }[] = [];
  const used = new Set<string>();

  let out = sanitizePostHtml(html).replace(/<h2>([\s\S]*?)<\/h2>/g, (_m, inner: string) => {
    const text = textOf(inner);
    let id = slugify(text) || 'section';
    let n = 2;
    while (used.has(id)) id = `${slugify(text) || 'section'}-${n++}`;
    used.add(id);
    toc.push({ id, text });
    return `<h2 id="${id}">${inner}</h2>`;
  });

  out = out.replace(/<hr data-cta="([a-z0-9-]+)" \/>|<hr data-cta="([a-z0-9-]+)">/g, (_m, a?: string, b?: string) => {
    const block = cfg.ctaBlocks[(a ?? b)!];
    return block ? `<aside class="blog-cta-inline">${block.html()}</aside>` : '';
  });

  out = out
    .replace(/<table>/g, '<div class="blog-table"><table>')
    .replace(/<\/table>/g, '</table></div>');

  // YouTube as a click-to-play thumbnail. The real player (≈1 MB of script and
  // a third-party cookie, even on youtube-nocookie) loads only when a reader
  // asks for it. Without JavaScript the link simply opens the video on YouTube.
  let videos = 0;
  out = out.replace(/<iframe\b([^>]*)>\s*<\/iframe>/g, (_m, attrs: string) => {
    const id = /src="https:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/([A-Za-z0-9_-]{6,20})/.exec(attrs)?.[1];
    if (!id) return '';
    videos++;
    const title = /title="([^"]*)"/.exec(attrs)?.[1] || 'YouTube video';
    return (
      `<div class="blog-embed blog-yt"><a href="https://www.youtube.com/watch?v=${id}" data-yt="${id}" aria-label="Play video: ${title}">` +
      `<img src="https://i.ytimg.com/vi/${id}/hqdefault.jpg" alt="" width="480" height="360" loading="lazy" decoding="async">` +
      `<span class="blog-yt-btn" aria-hidden="true"></span></a></div>`
    );
  });
  if (videos) out += YT_SCRIPT;

  return { html: out, toc };
}

/** Swaps a clicked thumbnail for the player. Ids are validated above, so no escaping is needed. */
const YT_SCRIPT =
  '<script>document.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[data-yt]");' +
  'if(!a)return;e.preventDefault();var f=document.createElement("iframe");' +
  'f.src="https://www.youtube-nocookie.com/embed/"+a.getAttribute("data-yt")+"?autoplay=1";' +
  'f.title=a.getAttribute("aria-label").replace(/^Play video: /,"");f.allow="autoplay; encrypted-media; picture-in-picture";' +
  // YouTube refuses to play (error 153) without a Referer, and the site's
  // Referrer-Policy is no-referrer, so the player gets its own policy.
  'f.referrerPolicy="strict-origin-when-cross-origin";f.allowFullscreen=true;a.parentNode.replaceChild(f,a);f.focus()});</script>';

// --- Pages -------------------------------------------------------------------

export interface ListPageInput {
  posts: BlogPostSummary[];
  total: number;
  pageNo: number;
  categories: BlogCategory[];
}

function pagesOf(cfg: BlogConfig, total: number): number {
  return Math.max(1, Math.ceil(total / cfg.perPage));
}

function pageUrl(base: string, n: number): string {
  return n === 1 ? base : `${base}?page=${n}`;
}

export function renderIndex(cfg: BlogConfig, input: ListPageInput): string {
  const pages = pagesOf(cfg, input.total);
  const base = blogUrl(cfg);
  const canonical = pageUrl(base, input.pageNo);
  const suffix = input.pageNo > 1 ? ` — page ${input.pageNo}` : '';

  const head = headTags(cfg, {
    title: `${cfg.blogTitle}${suffix} | ${cfg.siteName}`,
    description: description(cfg.blogDescription),
    canonical,
    index: true,
    ogType: 'website',
    rssUrl: blogUrl(cfg, '/feed.xml'),
    prev: input.pageNo > 1 ? pageUrl(base, input.pageNo - 1) : null,
    next: input.pageNo < pages ? pageUrl(base, input.pageNo + 1) : null,
    jsonLd: [blogLd(cfg), breadcrumbLd([{ name: cfg.siteName, url: cfg.baseUrl }, { name: cfg.blogTitle, url: base }])],
  });

  const body = `<div class="blog">
${hero('Blog', cfg.blogTitle, cfg.blogDescription, categoryNav(cfg, input.categories))}
<section class="blog-list"><div class="blog-wrap">
  ${grid(cfg, input.posts, input.pageNo === 1)}
  ${pagination(cfg.basePath, input.pageNo, pages)}
</div></section>
</div>`;
  return page(cfg, head, body);
}

export type ArchiveKind =
  | { kind: 'category'; category: BlogCategory }
  | { kind: 'tag'; tag: BlogTag }
  | { kind: 'author'; author: BlogAuthor };

export function renderArchive(cfg: BlogConfig, archive: ArchiveKind, input: ListPageInput): string {
  const pages = pagesOf(cfg, input.total);
  let path: string;
  let label: string;
  let title: string;
  let lede: string;
  let index = true;
  let extra = '';
  let meta = '';

  if (archive.kind === 'category') {
    path = `/category/${archive.category.slug}`;
    label = 'Category';
    title = archive.category.name;
    lede = archive.category.description;
    extra = categoryNav(cfg, input.categories, archive.category.slug);
  } else if (archive.kind === 'tag') {
    path = `/tag/${archive.tag.slug}`;
    label = 'Tag';
    title = archive.tag.name;
    lede = `Posts tagged “${archive.tag.name}”.`;
    // Tag pages are thin and overlap categories; keep them out of the index.
    index = false;
  } else {
    path = `/author/${archive.author.slug}`;
    label = archive.author.role || 'Author';
    title = archive.author.name;
    lede = archive.author.bio;
    extra = `<div class="blog-hero-avatar">${avatar(archive.author, 'lg')}</div>`;
    // No location, no element: an empty one would leave a gap under the name.
    if (archive.author.location) {
      meta = `<p class="blog-hero-location">${escapeHtml(archive.author.location)}</p>`;
    }
  }

  const base = blogUrl(cfg, path);
  const canonical = pageUrl(base, input.pageNo);
  const suffix = input.pageNo > 1 ? ` — page ${input.pageNo}` : '';

  const jsonLd: unknown[] = [
    breadcrumbLd([
      { name: cfg.siteName, url: cfg.baseUrl },
      { name: cfg.blogTitle, url: blogUrl(cfg) },
      { name: title, url: base },
    ]),
  ];
  if (archive.kind === 'author') {
    jsonLd.push({
      '@context': 'https://schema.org',
      '@type': 'ProfilePage',
      mainEntity: {
        '@type': 'Person',
        name: archive.author.name,
        ...(archive.author.role ? { jobTitle: archive.author.role } : {}),
        ...(archive.author.location ? { address: archive.author.location } : {}),
        ...(archive.author.bio ? { description: archive.author.bio } : {}),
        ...(archive.author.avatarUrl ? { image: absoluteUrl(cfg, archive.author.avatarUrl) } : {}),
        url: base,
      },
    });
  }

  const head = headTags(cfg, {
    title: `${title}${suffix} | ${cfg.blogTitle} | ${cfg.siteName}`,
    description: description(lede || `${title} — ${cfg.blogTitle}`),
    canonical,
    index,
    ogType: 'website',
    rssUrl: blogUrl(cfg, '/feed.xml'),
    prev: input.pageNo > 1 ? pageUrl(base, input.pageNo - 1) : null,
    next: input.pageNo < pages ? pageUrl(base, input.pageNo + 1) : null,
    jsonLd,
  });

  const body = `<div class="blog">
${hero(label, title, lede, extra, meta)}
<section class="blog-list"><div class="blog-wrap">
  ${grid(cfg, input.posts, false)}
  ${pagination(`${cfg.basePath}${path}`, input.pageNo, pages)}
</div></section>
</div>`;
  return page(cfg, head, body);
}

/**
 * The structured data the blog derives from the post, before any hand-written
 * block is merged in. Exported so the editor can show an author exactly what
 * they are extending or replacing, rather than asking them to guess.
 */
export function generatedPostSchema(cfg: BlogConfig, post: BlogPost): Record<string, unknown>[] {
  const canonical = post.canonicalUrl || blogUrl(cfg, `/${post.slug}`);
  const blocks = [
    postLd(cfg, post, canonical),
    breadcrumbLd([
      { name: cfg.siteName, url: cfg.baseUrl },
      { name: cfg.blogTitle, url: blogUrl(cfg) },
      ...(post.category ? [{ name: post.category.name, url: blogUrl(cfg, `/category/${post.category.slug}`) }] : []),
      { name: post.title, url: canonical },
    ]),
  ];
  if (post.faqs.length) blocks.push(faqLd(post.faqs));
  return blocks;
}

export function renderPost(
  cfg: BlogConfig,
  post: BlogPost,
  related: BlogPostSummary[],
  /** A preview: noindex, and this note in a bar across the top. */
  opts: { preview?: string } = {},
): string {
  const canonical = post.canonicalUrl || blogUrl(cfg, `/${post.slug}`);
  const { html, toc } = processBody(cfg, post.contentHtml);
  const withToc = toc.length >= 3;
  const rawImage = post.ogImageUrl ?? post.cover?.url ?? null;
  const social = rawImage ? (cfg.socialImage?.(rawImage) ?? null) : null;
  const image = absoluteUrl(cfg, social?.url ?? rawImage);

  // What the post itself says, then whatever the editor wrote by hand. In
  // EXTEND a custom block of the same @type takes the generated one's place,
  // so the page never carries two of anything. See core/schema.ts.
  const jsonLd = mergeSchema(generatedPostSchema(cfg, post), post.schemaJson, post.schemaMode);

  const head = headTags(cfg, {
    title: `${post.seoTitle || post.title} | ${cfg.siteName}`,
    description: description(post.metaDescription || post.excerpt || textOf(html)),
    canonical,
    index: !post.noindex && !opts.preview,
    follow: !post.nofollow,
    ogType: 'article',
    socialTitle: post.socialTitle,
    socialDescription: post.socialDescription,
    image,
    imageWidth: social?.width,
    imageHeight: social?.height,
    // The cover's alt text describes the cover, not a separate share image.
    imageAlt: post.ogImageUrl ? undefined : post.cover?.alt,
    publishedTime: post.publishedAt,
    modifiedTime: post.updatedAt,
    author: post.author?.name ?? null,
    section: post.category?.name ?? null,
    tags: post.tags.map((t) => t.name),
    rssUrl: blogUrl(cfg, '/feed.xml'),
    jsonLd,
  });

  const updated =
    post.publishedAt && post.updatedAt.getTime() - post.publishedAt.getTime() > 24 * 3600 * 1000
      ? `<span>Updated ${dateHtml(cfg, post.updatedAt)}</span>`
      : '';

  const crumbs = `<nav class="blog-crumbs" aria-label="Breadcrumb"><ol>
    <li><a href="/">Home</a></li>
    <li><a href="${cfg.basePath}">${escapeHtml(cfg.blogTitle)}</a></li>
    ${post.category ? `<li><a href="${cfg.basePath}/category/${post.category.slug}">${escapeHtml(post.category.name)}</a></li>` : ''}
  </ol></nav>`;

  const tocHtml = withToc
    ? `<nav class="blog-toc" aria-label="On this page"><span class="blog-label">On this page</span><ol>${toc
        .map((t) => `<li><a href="#${t.id}">${escapeHtml(t.text)}</a></li>`)
        .join('')}</ol></nav>`
    : '';

  const faqs = post.faqs.length
    ? `<section class="blog-faq" aria-labelledby="blogFaq"><h2 id="blogFaq">Frequently asked questions</h2>${post.faqs
        .map((f) => `<details><summary>${escapeHtml(f.q)}</summary><p>${escapeHtml(f.a)}</p></details>`)
        .join('')}</section>`
    : '';

  const tags = post.tags.length
    ? `<ul class="blog-tags" aria-label="Tags">${post.tags
        .map((t) => `<li><a href="${cfg.basePath}/tag/${t.slug}">${escapeHtml(t.name)}</a></li>`)
        .join('')}</ul>`
    : '';

  const authorBox = post.author
    ? `<aside class="blog-author">${avatar(post.author, 'lg')}<div><span class="blog-label">Written by</span><a class="blog-author-name" href="${cfg.basePath}/author/${post.author.slug}">${escapeHtml(post.author.name)}</a>${post.author.role ? `<span class="blog-author-role">${escapeHtml(post.author.role)}</span>` : ''}${post.author.location ? `<span class="blog-author-location">${escapeHtml(post.author.location)}</span>` : ''}${post.author.bio ? `<p>${escapeHtml(post.author.bio)}</p>` : ''}</div></aside>`
    : '';

  const relatedHtml = related.length
    ? `<section class="blog-related" aria-labelledby="blogRelated"><div class="blog-wrap"><h2 id="blogRelated">Keep reading</h2><div class="blog-grid">${related
        .map((p) => card(cfg, p))
        .join('')}</div></div></section>`
    : '';

  const footerCta = cfg.postFooterCta();

  const body = `<div class="blog">
${opts.preview ? `<div class="blog-preview-bar" role="status">${escapeHtml(opts.preview)}</div>` : ''}
<article class="blog-post">
  <header class="blog-hero post">
    <div class="blog-wrap">
      ${crumbs}
      ${post.category ? `<a class="blog-label" href="${cfg.basePath}/category/${post.category.slug}">${escapeHtml(post.category.name)}</a>` : ''}
      <h1 class="blog-h1">${escapeHtml(post.title)}</h1>
      ${post.excerpt ? `<p class="blog-lede">${escapeHtml(post.excerpt)}</p>` : ''}
      <p class="blog-meta">${post.author ? `<a class="blog-byline" href="${cfg.basePath}/author/${post.author.slug}">${avatar(post.author, 'sm')}${escapeHtml(post.author.name)}</a>` : ''}${dateHtml(cfg, post.publishedAt)}<span>${post.readingMinutes} min read</span>${updated}</p>
    </div>
  </header>
  ${post.cover ? `<figure class="blog-cover"><div class="blog-wrap">${coverImg(cfg, post, '(max-width: 1100px) 100vw, 1100px', true)}</div></figure>` : ''}
  <div class="blog-body${withToc ? ' with-toc' : ''}"><div class="blog-wrap">
    ${tocHtml}
    <div class="blog-main">
      <div class="blog-prose">${html}</div>
      ${faqs}
      ${tags}
      ${authorBox}
    </div>
  </div></div>
</article>
${footerCta ? `<section class="blog-footer-cta"><div class="blog-wrap">${footerCta}</div></section>` : ''}
${relatedHtml}
</div>`;
  return page(cfg, head, body, !!opts.preview);
}

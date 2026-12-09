import { escapeHtml, jsonForScript } from './text';
import type { BlogConfig, BlogFaq, BlogPost } from './types';

/**
 * Everything a search engine or a social card reads, for one blog page.
 *
 * The host's layout adds charset, viewport, favicon, fonts and verification
 * tags; this produces the rest, so every host gets identical SEO.
 */

export interface HeadInput {
  title: string;
  description: string;
  canonical: string;
  /** False for drafts in preview, tag pages and posts marked noindex. */
  index: boolean;
  /**
   * Whether engines may follow the links on the page. Separate from `index`,
   * because the two instructions are independent. Defaults to true: only a
   * post that asks for nofollow gets it.
   */
  follow?: boolean;
  ogType: 'website' | 'article';
  /** Share-card overrides. Empty or absent falls back to title/description. */
  socialTitle?: string;
  socialDescription?: string;
  image?: string | null;
  imageAlt?: string;
  imageWidth?: number;
  imageHeight?: number;
  publishedTime?: Date | null;
  modifiedTime?: Date | null;
  author?: string | null;
  section?: string | null;
  tags?: string[];
  prev?: string | null;
  next?: string | null;
  rssUrl: string;
  jsonLd: unknown[];
}

export function headTags(cfg: BlogConfig, h: HeadInput): string {
  const fallback = cfg.defaultSocialImage;
  if (!h.image && fallback) {
    const url = absoluteUrl(cfg, fallback.url);
    h = { ...h, image: url, imageWidth: fallback.width, imageHeight: fallback.height, imageAlt: fallback.alt };
  }
  // A share card falls back to what search sees, so nobody has to fill in the
  // same words twice to get a sensible card.
  const socialTitle = h.socialTitle || h.title;
  const socialDescription = h.socialDescription || h.description;
  const follow = h.follow ?? true;
  const robots = `${h.index ? 'index' : 'noindex'}, ${follow ? 'follow' : 'nofollow'}${h.index ? ', max-image-preview:large' : ''}`;
  const tags: string[] = [
    `<title>${escapeHtml(h.title)}</title>`,
    `<meta name="description" content="${escapeHtml(h.description)}">`,
    `<link rel="canonical" href="${escapeHtml(h.canonical)}">`,
    `<meta name="robots" content="${robots}">`,
    `<link rel="alternate" type="application/rss+xml" title="${escapeHtml(cfg.blogTitle)}" href="${escapeHtml(h.rssUrl)}">`,
    `<meta property="og:type" content="${h.ogType}">`,
    `<meta property="og:site_name" content="${escapeHtml(cfg.siteName)}">`,
    `<meta property="og:locale" content="${escapeHtml(cfg.locale.replace('-', '_'))}">`,
    `<meta property="og:url" content="${escapeHtml(h.canonical)}">`,
    `<meta property="og:title" content="${escapeHtml(socialTitle)}">`,
    `<meta property="og:description" content="${escapeHtml(socialDescription)}">`,
    `<meta name="twitter:card" content="${h.image ? 'summary_large_image' : 'summary'}">`,
    `<meta name="twitter:title" content="${escapeHtml(socialTitle)}">`,
    `<meta name="twitter:description" content="${escapeHtml(socialDescription)}">`,
  ];
  if (h.image) {
    tags.push(
      `<meta property="og:image" content="${escapeHtml(h.image)}">`,
      `<meta name="twitter:image" content="${escapeHtml(h.image)}">`,
    );
    if (h.imageWidth && h.imageHeight) {
      tags.push(
        `<meta property="og:image:width" content="${h.imageWidth}">`,
        `<meta property="og:image:height" content="${h.imageHeight}">`,
      );
    }
    if (h.imageAlt) tags.push(`<meta property="og:image:alt" content="${escapeHtml(h.imageAlt)}">`);
  }
  if (h.ogType === 'article') {
    if (h.publishedTime) tags.push(`<meta property="article:published_time" content="${h.publishedTime.toISOString()}">`);
    if (h.modifiedTime) tags.push(`<meta property="article:modified_time" content="${h.modifiedTime.toISOString()}">`);
    if (h.author) tags.push(`<meta property="article:author" content="${escapeHtml(h.author)}">`);
    if (h.section) tags.push(`<meta property="article:section" content="${escapeHtml(h.section)}">`);
    for (const tag of h.tags ?? []) tags.push(`<meta property="article:tag" content="${escapeHtml(tag)}">`);
  }
  if (h.prev) tags.push(`<link rel="prev" href="${escapeHtml(h.prev)}">`);
  if (h.next) tags.push(`<link rel="next" href="${escapeHtml(h.next)}">`);
  for (const block of h.jsonLd) {
    tags.push(`<script type="application/ld+json">${jsonForScript(block)}</script>`);
  }
  return tags.join('\n');
}

export function blogUrl(cfg: BlogConfig, path = ''): string {
  return `${cfg.baseUrl}${cfg.basePath}${path}`;
}

/**
 * Uploaded images are stored with site-relative URLs (/public/_media/...).
 * Social cards and structured data need absolute ones.
 */
export function absoluteUrl(cfg: BlogConfig, url: string | null): string | null {
  if (!url) return null;
  return url.startsWith('/') ? `${cfg.baseUrl}${url}` : url;
}

export function breadcrumbLd(items: { name: string; url: string }[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

export function postLd(cfg: BlogConfig, post: BlogPost, canonical: string): Record<string, unknown> {
  const image = absoluteUrl(cfg, post.ogImageUrl ?? post.cover?.url ?? null);
  return {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: post.title,
    description: post.metaDescription || post.excerpt,
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonical },
    url: canonical,
    datePublished: post.publishedAt?.toISOString(),
    dateModified: post.updatedAt.toISOString(),
    ...(image ? { image: [image] } : {}),
    ...(post.category ? { articleSection: post.category.name } : {}),
    ...(post.tags.length ? { keywords: post.tags.map((t) => t.name).join(', ') } : {}),
    inLanguage: cfg.locale,
    author: post.author
      ? {
          '@type': 'Person',
          name: post.author.name,
          url: blogUrl(cfg, `/author/${post.author.slug}`),
          ...(post.author.role ? { jobTitle: post.author.role } : {}),
        }
      : { '@type': 'Organization', name: cfg.publisher.name, url: cfg.baseUrl },
    publisher: {
      '@type': 'Organization',
      name: cfg.publisher.name,
      url: cfg.baseUrl,
      logo: { '@type': 'ImageObject', url: cfg.publisher.logoUrl },
    },
  };
}

export function faqLd(faqs: BlogFaq[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((faq) => ({
      '@type': 'Question',
      name: faq.q,
      acceptedAnswer: { '@type': 'Answer', text: faq.a },
    })),
  };
}

export function blogLd(cfg: BlogConfig): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'Blog',
    name: cfg.blogTitle,
    description: cfg.blogDescription,
    url: blogUrl(cfg),
    inLanguage: cfg.locale,
    publisher: { '@type': 'Organization', name: cfg.publisher.name, url: cfg.baseUrl },
  };
}

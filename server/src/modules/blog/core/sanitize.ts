import sanitizeHtml from 'sanitize-html';

/**
 * The only HTML a post body may contain.
 *
 * Run on save AND on render: on save so what is stored is clean, on render so
 * a row written some other way (a script, an import, a bad migration) still
 * cannot put markup on the public site that the editor could not have.
 *
 * Deliberate choices:
 * - No <h1>: the post title is the page's only H1. An H1 in the body is
 *   demoted to H2 rather than dropped, so a pasted document keeps its shape.
 * - No style or class attributes: posts take the site's look, not the look of
 *   whatever document they were pasted from.
 * - Call-to-action placeholders: the editor writes <div data-cta="name">,
 *   stored as <hr data-cta="name"> (a void element, so it cannot wrap
 *   anything). The renderer swaps it for the host's trusted CTA HTML. Any
 *   other <div> is not allowed, and the sanitiser drops the tag but keeps
 *   what was inside it.
 * - Embeds: YouTube only, through the privacy-enhanced domain.
 */

const YOUTUBE_EMBED = /^https:\/\/(www\.)?(youtube-nocookie\.com|youtube\.com)\/embed\/[A-Za-z0-9_-]{6,20}(\?[\w=&-]*)?$/;

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'p', 'h2', 'h3', 'h4', 'strong', 'b', 'em', 'i', 'u', 's', 'sub', 'sup', 'mark',
    'a', 'ul', 'ol', 'li', 'blockquote', 'hr', 'br', 'code', 'pre',
    'img', 'figure', 'figcaption',
    'table', 'thead', 'tbody', 'tr', 'th', 'td', 'caption',
    'iframe',
  ],
  allowedAttributes: {
    a: ['href', 'title', 'rel', 'target'],
    // loading/decoding are set by the img transform below.
    img: ['src', 'alt', 'width', 'height', 'title', 'loading', 'decoding'],
    th: ['colspan', 'rowspan', 'scope'],
    td: ['colspan', 'rowspan'],
    ol: ['start'],
    hr: ['data-cta'],
    iframe: ['src', 'title', 'allowfullscreen'],
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowedSchemesByTag: { img: ['https', 'http'] },
  allowProtocolRelative: false,
  allowedIframeHostnames: ['www.youtube-nocookie.com', 'youtube-nocookie.com', 'www.youtube.com', 'youtube.com'],
  transformTags: {
    h1: 'h2',
    h5: 'h4',
    h6: 'h4',
    a: (tagName, attribs) => {
      const href = attribs.href ?? '';
      const external = /^https?:\/\//i.test(href);
      const rel = new Set((attribs.rel ?? '').split(/\s+/).filter((r) => ['nofollow', 'sponsored', 'ugc'].includes(r)));
      if (external) {
        rel.add('noopener');
      }
      const out: Record<string, string> = { href };
      if (attribs.title) out.title = attribs.title;
      if (rel.size) out.rel = [...rel].join(' ');
      if (external && attribs.target === '_blank') out.target = '_blank';
      return { tagName, attribs: out };
    },
    img: (tagName, attribs) => ({
      tagName,
      attribs: { ...attribs, alt: attribs.alt ?? '', loading: 'lazy', decoding: 'async' },
    }),
  },
  exclusiveFilter: (frame) =>
    frame.tag === 'iframe' && !YOUTUBE_EMBED.test(frame.attribs.src ?? ''),
};

const CTA_DIV = /<div\s+data-cta=["']([a-z0-9-]{1,40})["'][^>]*>\s*<\/div>/gi;

export function sanitizePostHtml(html: string): string {
  return sanitizeHtml(html.replace(CTA_DIV, '<hr data-cta="$1">'), OPTIONS).trim();
}

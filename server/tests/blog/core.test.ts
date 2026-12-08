import { describe, expect, it } from 'vitest';
import { sanitizePostHtml } from '../../src/modules/blog/core/sanitize';
import { isValidSlug, readingMinutes, slugify, truncate } from '../../src/modules/blog/core/text';
import { processBody } from '../../src/modules/blog/core/render';
import { headTags } from '../../src/modules/blog/core/seo';
import type { BlogConfig } from '../../src/modules/blog/core/types';

/**
 * The portable core, without a database. These tests travel with the core to
 * every platform that uses the blog.
 */

describe('sanitizePostHtml', () => {
  it('removes scripts, event handlers and javascript: links', () => {
    const out = sanitizePostHtml(
      '<p onclick="steal()">Hi<script>alert(1)</script></p><a href="javascript:alert(1)">x</a><img src="https://a.test/i.png" onerror="x()">',
    );
    expect(out).not.toMatch(/script|onclick|onerror|javascript:/i);
    expect(out).toContain('<p>Hi</p>');
  });

  it('demotes h1 to h2 so the title stays the only h1', () => {
    expect(sanitizePostHtml('<h1>Big</h1>')).toBe('<h2>Big</h2>');
  });

  it('strips style and class attributes from pasted documents', () => {
    expect(sanitizePostHtml('<p class="x" style="color:red">Text</p>')).toBe('<p>Text</p>');
  });

  it('keeps the content of a plain div but not the div', () => {
    expect(sanitizePostHtml('<div><div><p>Inner</p></div></div>')).toBe('<p>Inner</p>');
  });

  it('turns a CTA placeholder into an hr marker', () => {
    expect(sanitizePostHtml('<div data-cta="start-trial"></div>')).toMatch(/^<hr data-cta="start-trial"\s*\/?>$/);
  });

  it('marks external links noopener and keeps nofollow, drops other rel values', () => {
    const out = sanitizePostHtml('<a href="https://x.test" rel="nofollow me" target="_blank">x</a><a href="/pricing" target="_blank">y</a>');
    expect(out).toContain('<a href="https://x.test" rel="nofollow noopener" target="_blank">x</a>');
    expect(out).toContain('<a href="/pricing">y</a>');
  });

  it('allows YouTube embeds and nothing else', () => {
    const yt = sanitizePostHtml('<iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"></iframe>');
    expect(yt).toContain('<iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
    expect(sanitizePostHtml('<iframe src="https://evil.test/embed/abc"></iframe>')).toBe('');
    expect(sanitizePostHtml('<iframe src="https://www.youtube.com/watch?v=dQw4w9WgXcQ"></iframe>')).toBe('');
  });

  it('makes images lazy and always gives them an alt attribute', () => {
    const out = sanitizePostHtml('<img src="https://a.test/i.png">');
    expect(out).toContain('alt=""');
    expect(out).toContain('loading="lazy"');
  });
});

describe('text helpers', () => {
  it('slugify folds accents, joins words and trims', () => {
    expect(slugify('  Céramique & Glaze: 101!  ')).toBe('ceramique-and-glaze-101');
    expect(slugify('a'.repeat(100))).toHaveLength(80);
  });

  it('isValidSlug rejects reserved and malformed slugs', () => {
    expect(isValidSlug('pricing-guide')).toBe(true);
    expect(isValidSlug('category')).toBe(false);
    expect(isValidSlug('feed.xml')).toBe(false);
    expect(isValidSlug('Bad Slug')).toBe(false);
    expect(isValidSlug('-x')).toBe(false);
  });

  it('readingMinutes is at least one and counts words, not tags', () => {
    expect(readingMinutes('<p>short</p>')).toBe(1);
    expect(readingMinutes(`<p>${'word '.repeat(690)}</p>`)).toBe(3);
  });

  it('truncate cuts at a word and adds an ellipsis', () => {
    expect(truncate('one two three four', 12)).toBe('one two…');
    expect(truncate('short', 12)).toBe('short');
  });
});

describe('processBody', () => {
  const cfg = {
    ctaBlocks: { 'start-trial': { label: 'Trial', html: () => '<b>TRY</b>' } },
  } as unknown as BlogConfig;

  it('gives every h2 a unique id and lists them for the contents', () => {
    const { html, toc } = processBody(cfg, '<h2>Costs</h2><p>x</p><h2>Costs</h2><h3>Not listed</h3>');
    expect(toc).toEqual([
      { id: 'costs', text: 'Costs' },
      { id: 'costs-2', text: 'Costs' },
    ]);
    expect(html).toContain('<h2 id="costs">Costs</h2>');
    expect(html).toContain('<h2 id="costs-2">Costs</h2>');
  });

  it('swaps known CTA placeholders for host HTML and drops unknown ones', () => {
    const { html } = processBody(cfg, '<div data-cta="start-trial"></div><div data-cta="nope"></div>');
    expect(html).toBe('<aside class="blog-cta-inline"><b>TRY</b></aside>');
  });

  it('wraps tables and embeds so they cannot widen the page on a phone', () => {
    const { html } = processBody(
      cfg,
      '<table><tr><td>1</td></tr></table><iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"></iframe>',
    );
    expect(html).toMatch(/^<div class="blog-table"><table>/);
    expect(html).toContain('<div class="blog-embed blog-yt">');
  });

  it('shows YouTube as a thumbnail that loads the player only on click', () => {
    const { html } = processBody(cfg, '<p>x</p><iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" title="How to centre clay"></iframe>');
    expect(html).not.toContain('<iframe');
    expect(html).toContain('href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"');
    expect(html).toContain('src="https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"');
    expect(html).toContain('aria-label="Play video: How to centre clay"');
    expect(html.match(/<script>/g)).toHaveLength(1);
    expect(processBody(cfg, '<p>no video</p>').html).not.toContain('<script>');
  });

  it('sanitises again at render, whatever is stored', () => {
    const { html } = processBody(cfg, '<p>ok</p><script>alert(1)</script>');
    expect(html).toBe('<p>ok</p>');
  });
});

describe('headTags', () => {
  const cfg = {
    baseUrl: 'https://example.com',
    siteName: 'Example',
    blogTitle: 'The blog',
    locale: 'en-US',
    defaultSocialImage: { url: '/blog/_og/default.jpg', width: 1200, height: 630, alt: 'The blog' },
  } as unknown as BlogConfig;
  const base = { title: 'T', description: 'D', canonical: 'https://example.com/blog', index: true, ogType: 'website' as const, rssUrl: '/feed.xml', jsonLd: [] };

  it('falls back to the default share image, absolute and sized', () => {
    const head = headTags(cfg, base);
    expect(head).toContain('<meta property="og:image" content="https://example.com/blog/_og/default.jpg">');
    expect(head).toContain('<meta property="og:image:width" content="1200">');
    expect(head).toContain('<meta property="og:image:alt" content="The blog">');
    expect(head).toContain('<meta name="twitter:card" content="summary_large_image">');
  });

  it("keeps a page's own image", () => {
    const head = headTags(cfg, { ...base, image: 'https://cdn.example.com/a.jpg' });
    expect(head).toContain('content="https://cdn.example.com/a.jpg"');
    expect(head).not.toContain('default.jpg');
  });
});

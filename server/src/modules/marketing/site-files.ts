import type { Prisma } from '@prisma/client';
import { config } from '../../config';
import { prisma } from '../../lib/prisma';
import { BRAND, type Page } from './content';
import { renderRobots } from './render';

/**
 * robots.txt, llms.txt and the sitemap's exclusion list, as editable text.
 *
 * Why a database row rather than the constants they replace: an SEO team
 * should not need a deploy to change a crawl rule, and the three files are the
 * ones where a wrong line is expensive and a quick fix matters. Every save
 * keeps the previous text, so "undo" is a click.
 *
 * A file nobody has saved has NO row. The public routes fall back to the
 * built-in default, so a fresh database serves exactly what the hardcoded
 * version used to. That also means "restore the default" is a delete, not a
 * copy of today's default frozen into a row.
 */

export type SiteFileKey = 'ROBOTS' | 'LLMS' | 'SITEMAP_EXCLUSIONS' | 'TRACKING';

/**
 * The three files the SEO desk edits as text, and all that /api/site-files
 * serves. TRACKING is deliberately NOT here: it is a settings object rather
 * than a file, it has a router of its own (tracking.route.ts) because the
 * custom code boxes need a narrower permission than robots.txt, and leaving
 * it out of this list is what keeps that router the only way to write it.
 */
export const SITE_FILE_KEYS: SiteFileKey[] = ['ROBOTS', 'LLMS', 'SITEMAP_EXCLUSIONS'];

/** Hard cap, so a paste accident cannot fill the column. */
export const MAX_SITE_FILE_BYTES = 64 * 1024;

const base = () => config.PUBLIC_URL.replace(/\/$/, '');

// --- Defaults --------------------------------------------------------------

/**
 * llms.txt is a proposed convention, not a standard: it is a Markdown map of
 * the site for language models. Nothing guarantees any tool reads it. It costs
 * one file, which is why it is here at all.
 */
export function defaultLlms(pages: Page[], posts: { slug: string; title: string; excerpt: string }[]): string {
  const url = base();
  const line = (title: string, href: string, note: string) =>
    `- [${title}](${href})${note ? `: ${note.replace(/\s+/g, ' ').trim()}` : ''}`;

  const guides = pages.filter((p) => p.article);
  const main = pages.filter((p) => !p.article);

  return `# ${BRAND}

> Booking and scheduling software for studios, tours and workshops that run on
> equipment: classes, private lessons, mobile parties and multi-day courses,
> with wheels, kayaks, benches and kilns treated as real capacity.

## Pages

${main.map((p) => line(p.title, `${url}/${p.slug}`, p.description)).join('\n')}

## Guides

${guides.map((p) => line(p.title, `${url}/${p.slug}`, p.description)).join('\n')}

## Blog

${posts.length ? posts.map((p) => line(p.title, `${url}/blog/${p.slug}`, p.excerpt)).join('\n') : '- No posts yet.'}

## Notes

- Prices are listed on ${url}/pricing and are authoritative there.
- The dashboard at ${config.APP_URL} is behind a login and is not public.
`;
}

const DEFAULT_EXCLUSIONS = `# One path per line; blank lines and # comments are ignored.
# A path listed here is left out of /sitemap.xml. It is NOT hidden from
# search — that is what noindex on the page itself, or robots.txt, is for.
`;

// --- Reading ---------------------------------------------------------------

export interface SiteFileState {
  key: SiteFileKey;
  content: string;
  /** True when no one has saved it and this is the built-in text. */
  isDefault: boolean;
  updatedAt: Date | null;
  updatedByEmail: string | null;
}

async function defaultFor(key: SiteFileKey): Promise<string> {
  if (key === 'ROBOTS') return renderRobots();
  if (key === 'SITEMAP_EXCLUSIONS') return DEFAULT_EXCLUSIONS;
  // Imported lazily for the same reason as the content below: tracking.ts
  // reads this file's rows, and a static import both ways is a cycle.
  if (key === 'TRACKING') return (await import('./tracking')).defaultTrackingJson();

  // Built lazily: it reads the live content, so it is a draft of the site as
  // it is now rather than as it was when someone last deployed.
  const { ALL_PAGES } = await import('./content');
  const { LEGAL_PAGES } = await import('./legal');
  const posts = await prisma.blogPost.findMany({
    where: { status: 'PUBLISHED', publishedAt: { not: null, lte: new Date() }, noindex: false },
    select: { slug: true, title: true, excerpt: true },
    orderBy: { publishedAt: 'desc' },
    take: 200,
  });
  return defaultLlms([...ALL_PAGES, ...LEGAL_PAGES], posts);
}

export async function readSiteFile(key: SiteFileKey): Promise<SiteFileState> {
  const row = await prisma.siteFile.findUnique({ where: { key } });
  if (!row) {
    return { key, content: await defaultFor(key), isDefault: true, updatedAt: null, updatedByEmail: null };
  }
  return {
    key,
    content: row.content,
    isDefault: false,
    updatedAt: row.updatedAt,
    updatedByEmail: row.updatedByEmail,
  };
}

// --- Writing ---------------------------------------------------------------

/** Revisions kept per file. */
const REVISIONS_KEPT = 30;

export async function saveSiteFile(
  /** The caller's transaction, so the change and its audit row commit together. */
  tx: Prisma.TransactionClient,
  key: SiteFileKey,
  content: string,
  email: string,
): Promise<SiteFileState> {
  {
    const before = await tx.siteFile.findUnique({ where: { key } });

    const row = await tx.siteFile.upsert({
      where: { key },
      create: { key, content, updatedByEmail: email },
      update: { content, updatedByEmail: email },
    });

    // The revision records what the file WAS, so restoring one puts back a
    // text that really was served. The first save of a file has no "before",
    // and the built-in default is always reachable through Restore default.
    if (before && before.content !== content) {
      await tx.siteFileRevision.create({
        data: { key, content: before.content, savedByEmail: before.updatedByEmail },
      });
      const old = await tx.siteFileRevision.findMany({
        where: { key },
        orderBy: { createdAt: 'desc' },
        skip: REVISIONS_KEPT,
        select: { id: true },
      });
      if (old.length) await tx.siteFileRevision.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
    }

    return {
      key,
      content: row.content,
      isDefault: false,
      updatedAt: row.updatedAt,
      updatedByEmail: row.updatedByEmail,
    };
  }
}

/** Back to the built-in text: the row goes, and with it its history. */
export async function resetSiteFile(tx: Prisma.TransactionClient, key: SiteFileKey): Promise<void> {
  await tx.siteFile.deleteMany({ where: { key } });
}

export async function listSiteFileRevisions(key: SiteFileKey) {
  return prisma.siteFileRevision.findMany({
    where: { key },
    orderBy: { createdAt: 'desc' },
    take: REVISIONS_KEPT,
    select: { id: true, savedByEmail: true, createdAt: true, content: true },
  });
}

// --- robots.txt checking ---------------------------------------------------

export interface SiteFileProblem {
  line: number;
  text: string;
  message: string;
  severity: 'error' | 'warning';
}

const ROBOTS_FIELDS = new Set([
  'user-agent',
  'allow',
  'disallow',
  'sitemap',
  'crawl-delay',
  'host',
  'clean-param',
  'noindex',
]);

/**
 * What a crawler would object to, and what a person would regret.
 *
 * Deliberately not a parser: the file is small and the useful checks are
 * shallow. The one that matters is `blocksEverything`, because that is the
 * mistake that takes a site out of the index and is invisible until traffic
 * drops weeks later.
 */
export function checkRobots(content: string): { problems: SiteFileProblem[]; blocksEverything: boolean } {
  const problems: SiteFileProblem[] = [];
  const lines = content.split(/\r?\n/);

  let seenGroup = false;
  let hasSitemap = false;
  // Agents whose group contains a bare `Disallow: /`.
  const blocked = new Set<string>();
  let current: string[] = [];

  lines.forEach((raw, i) => {
    const text = raw.trim();
    if (!text || text.startsWith('#')) return;

    const at = text.indexOf(':');
    if (at < 1) {
      problems.push({ line: i + 1, text: raw, message: 'Not a "Field: value" line.', severity: 'error' });
      return;
    }
    const field = text.slice(0, at).trim().toLowerCase();
    const value = text.slice(at + 1).trim();

    if (!ROBOTS_FIELDS.has(field)) {
      problems.push({ line: i + 1, text: raw, message: `Crawlers ignore "${field}".`, severity: 'warning' });
      return;
    }

    if (field === 'user-agent') {
      seenGroup = true;
      current = [value.toLowerCase()];
      return;
    }

    if (field === 'sitemap') {
      hasSitemap = true;
      if (!/^https?:\/\//i.test(value)) {
        problems.push({ line: i + 1, text: raw, message: 'A sitemap must be a full http(s) address.', severity: 'error' });
      }
      return;
    }

    if (field === 'allow' || field === 'disallow') {
      if (!current.length) {
        problems.push({
          line: i + 1,
          text: raw,
          message: `"${field}" before any User-agent line, so it applies to nobody.`,
          severity: 'error',
        });
        return;
      }
      if (value && !value.startsWith('/') && !value.startsWith('*')) {
        problems.push({ line: i + 1, text: raw, message: 'A path should start with "/".', severity: 'warning' });
      }
      if (field === 'disallow' && value === '/') for (const agent of current) blocked.add(agent);
    }
  });

  if (!seenGroup) {
    problems.push({ line: 0, text: '', message: 'No User-agent line, so no rule applies to anything.', severity: 'error' });
  }
  if (!hasSitemap) {
    problems.push({
      line: 0,
      text: '',
      message: `No Sitemap line. Add "Sitemap: ${base()}/sitemap.xml".`,
      severity: 'warning',
    });
  }

  return { problems, blocksEverything: blocked.has('*') };
}

// --- Sitemap exclusions ----------------------------------------------------

/** Paths the sitemap leaves out, as site-relative strings ('/pricing'). */
export async function sitemapExclusions(): Promise<Set<string>> {
  const { content } = await readSiteFile('SITEMAP_EXCLUSIONS');
  const out = new Set<string>();
  for (const raw of content.split(/\r?\n/)) {
    const text = raw.trim();
    if (!text || text.startsWith('#')) continue;
    // Accept a full URL or a path; store the path, without a trailing slash.
    const path = text.startsWith('http') ? new URL(text).pathname : text;
    out.add(path.replace(/\/$/, '') || '/');
  }
  return out;
}

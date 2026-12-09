/**
 * Custom JSON-LD on a post.
 *
 * The blog already builds BlogPosting, BreadcrumbList and FAQPage from the
 * post itself, and that is right for almost everything. This is for the cases
 * it cannot know about: a HowTo, a Person the author record does not describe,
 * a Product the article is about.
 *
 * Two rules decide everything here.
 *
 * 1. **No duplicates.** Two BlogPosting blocks on one page is worse than one
 *    imperfect block — search engines pick one, and which one is not yours to
 *    choose. So in EXTEND mode a custom block REPLACES the generated block of
 *    the same `@type` rather than joining it. REPLACE drops the generated set
 *    entirely, for the rare page the blog has guessed wrong about.
 *
 * 2. **Nothing unparsed reaches the page.** The stored text is parsed here and
 *    re-serialised by the renderer, so a `</script>` in the text cannot close
 *    the tag: it goes out as JSON, escaped. If the text does not parse at all,
 *    the generated blocks render alone — a page is never left with broken
 *    markup, even if a row is edited straight in the database.
 */

export type BlogSchemaMode = 'EXTEND' | 'REPLACE';

/** Large enough for a long HowTo, small enough that a paste accident shows. */
export const MAX_SCHEMA_BYTES = 32 * 1024;

/** More than this on one page is a mistake, not a strategy. */
const MAX_BLOCKS = 20;

export interface ParsedSchema {
  /** The blocks, ready to render. Empty when there are none, or on an error. */
  blocks: Record<string, unknown>[];
  /** What is wrong with the text, in words an editor can act on. */
  error: string | null;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The `@type` to match on, lower-cased. An array of types matches on its first. */
export function schemaTypeOf(block: Record<string, unknown>): string | null {
  const type = block['@type'];
  if (typeof type === 'string' && type.trim()) return type.trim().toLowerCase();
  if (Array.isArray(type)) {
    const first = type.find((t) => typeof t === 'string' && t.trim());
    if (typeof first === 'string') return first.trim().toLowerCase();
  }
  return null;
}

/**
 * Reads the stored text. Never throws: an editor typing a half-written block
 * is the normal case, not an exception.
 */
export function parseCustomSchema(raw: string): ParsedSchema {
  const text = (raw ?? '').trim();
  if (!text) return { blocks: [], error: null };

  if (text.length > MAX_SCHEMA_BYTES) {
    return { blocks: [], error: `That is ${text.length} characters; the limit is ${MAX_SCHEMA_BYTES}.` };
  }

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    // JSON.parse says "Unexpected token } in JSON at position 214", which is
    // the most useful thing anyone has to go on. Kept as-is.
    return { blocks: [], error: `That is not valid JSON. ${(err as Error).message}` };
  }

  // A graph, a list, or one block — all three are things people paste.
  const list = isPlainObject(value) && Array.isArray(value['@graph'])
    ? (value['@graph'] as unknown[])
    : Array.isArray(value)
      ? value
      : [value];

  if (!list.length) return { blocks: [], error: null };
  if (list.length > MAX_BLOCKS) {
    return { blocks: [], error: `That is ${list.length} blocks; the limit is ${MAX_BLOCKS}.` };
  }

  const blocks: Record<string, unknown>[] = [];
  for (const [i, entry] of list.entries()) {
    const at = list.length > 1 ? ` (block ${i + 1})` : '';
    if (!isPlainObject(entry)) {
      return { blocks: [], error: `Every block must be a JSON object${at}.` };
    }
    if (!schemaTypeOf(entry)) {
      return { blocks: [], error: `Every block needs an "@type"${at} — BlogPosting, FAQPage, HowTo and so on.` };
    }
    // Added rather than demanded: leaving it out is the commonest slip, and
    // the block is meaningless without it.
    blocks.push('@context' in entry ? entry : { '@context': 'https://schema.org', ...entry });
  }

  return { blocks, error: null };
}

/**
 * What the page will carry.
 *
 * Empty custom text means the post is untouched, whichever mode is set — so
 * switching to REPLACE and typing nothing cannot silently strip a post's
 * structured data.
 */
export function mergeSchema(
  generated: Record<string, unknown>[],
  raw: string,
  mode: BlogSchemaMode,
): Record<string, unknown>[] {
  const { blocks, error } = parseCustomSchema(raw);
  if (error || !blocks.length) return generated;
  if (mode === 'REPLACE') return blocks;

  const claimed = new Set(blocks.map(schemaTypeOf).filter((t): t is string => !!t));
  return [...generated.filter((block) => {
    const type = schemaTypeOf(block);
    return !type || !claimed.has(type);
  }), ...blocks];
}

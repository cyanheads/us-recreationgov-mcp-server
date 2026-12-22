/**
 * @fileoverview Turns caller text into an FTS5 query. Every term reaches FTS5 as
 * a quoted phrase, so no caller text is ever read as query syntax.
 * @module services/query/fts-query
 */

/** One required term. */
export interface SearchTerm {
  /** The FTS5 expression it runs as. */
  match: string;
  /** As the caller wrote it. */
  text: string;
}

/** A query FTS5 can run. */
export interface SearchQuery {
  /** Every term joined with `AND`. */
  match: string;
  terms: readonly SearchTerm[];
}

/** Dropped when another term remains, so "permits for Half Dome" doesn't require "for". */
const STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'at',
  'for',
  'in',
  'of',
  'on',
  'the',
  'to',
]);

/** Spellings RIDB uses interchangeably. */
const EQUIVALENTS: readonly (readonly string[])[] = [
  ['mt', 'mount'],
  ['st', 'saint'],
  ['ft', 'fort'],
  ['nf', 'national forest'],
  ['np', 'national park'],
  ['nwr', 'national wildlife refuge'],
  ['cg', 'campground'],
];
const EQUIVALENTS_BY_WORD: ReadonlyMap<string, readonly string[]> = new Map(
  EQUIVALENTS.flatMap((group) => group.map((word) => [word, group] as const)),
);

/** An FTS5 string. Punctuation inside splits as it did in the index: `Charon's` is `charon s`. */
const phrase = (text: string) => `"${text.replaceAll('"', '""')}"`;

/** Letters and digits only, lower case, to look a term up in the tables above. */
const wordOf = (term: string) => term.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Undefined when the text holds no letter or digit. */
export function buildSearchQuery(text: string): SearchQuery | undefined {
  // Control characters separate too: SQLite ends the query text at a NUL.
  const words = new Map(
    text
      .split(/[\s\p{Cc}]+/u)
      .map((term) => [wordOf(term), term] as const)
      .filter(([word]) => word !== ''),
  );
  const meaningful = [...words].filter(([word]) => !STOP_WORDS.has(word));
  const terms = (meaningful.length > 0 ? meaningful : [...words]).map(([word, term]) => {
    const group = EQUIVALENTS_BY_WORD.get(word);
    return { text: term, match: group ? `(${group.map(phrase).join(' OR ')})` : phrase(term) };
  });
  return terms.length > 0
    ? { terms, match: terms.map(({ match }) => match).join(' AND ') }
    : undefined;
}

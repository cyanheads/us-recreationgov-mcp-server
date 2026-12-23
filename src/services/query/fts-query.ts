/**
 * @fileoverview Turns caller text into an FTS5 query. Every term reaches FTS5 as
 * a quoted phrase, so no caller text is ever read as query syntax.
 * @module services/query/fts-query
 */

import { foldApostrophes, joinApostrophes } from '@/services/directory/schema.js';

/** One required term. */
export interface SearchTerm {
  /** True for `campground`, which is in so many names that it doesn't tell one from another. */
  isGeneric: boolean;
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
  /** The words as one phrase, for a name that holds them side by side; see `phraseOf`. */
  together: string | undefined;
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

const GENERIC_WORDS: ReadonlySet<string> = new Set(['campground', 'campgrounds', 'cg']);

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

/** An FTS5 string. Punctuation inside splits as it did in the index: `D'Alene` is `d alene`. */
const phrase = (text: string) => `"${text.replaceAll('"', '""')}"`;

const anyOf = (texts: readonly string[]) => `(${texts.map(phrase).join(' OR ')})`;

/** A term with an apostrophe inside is looked for both apart and as one word, since either may be published. */
function matchOf(term: string): string {
  const apart = foldApostrophes(term);
  // Only a possessive typed as two words has a space; see `splitTerms`. Its s may also be an initial.
  const [word = '', s] = apart.split(' ');
  if (s !== undefined) return `(${phrase(word + s)} OR (${phrase(word)} AND ${phrase(s)}))`;
  const joined = joinApostrophes(apart);
  return joined === apart ? phrase(apart) : anyOf([apart, joined]);
}

/** Letters and digits only, without case or accents. Terms with the same one ask for the same thing. */
const wordOf = (term: string) =>
  foldApostrophes(term)
    .normalize('NFD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

/** The text at its spaces, except that `Devil s` stays together: it is `Devil's` without the mark. */
function splitTerms(text: string): string[] {
  const terms: string[] = [];
  // Control characters separate too: SQLite ends the query text at a NUL.
  for (const term of text.split(/[\s\p{Cc}]+/u)) {
    const last = terms.at(-1);
    // `S.` is an initial.
    const isPossessive =
      /^s[^\p{L}\p{N}.]*$/iu.test(term) &&
      last !== undefined &&
      /^[^ ]*[\p{L}\p{M}]$/u.test(last) &&
      !STOP_WORDS.has(wordOf(last));
    if (isPossessive) terms[terms.length - 1] = `${last} ${term}`;
    else terms.push(term);
  }
  return terms;
}

/** The terms that tell one record from another: all of them when each is generic. */
export function tellingTerms({ terms }: SearchQuery): readonly SearchTerm[] {
  const telling = terms.filter(({ isGeneric }) => !isGeneric);
  return telling.length > 0 ? telling : terms;
}

/**
 * Everything typed from the first to the last word that tells one record from
 * another, as one phrase: a name says `Lake of the Woods`, not `Lake Woods`.
 * Undefined for a lone word, and for a text with an abbreviation, whose phrase
 * would tell `Mt. Whitney` from `Mount Whitney`.
 */
function phraseOf(typed: readonly (readonly [word: string, term: string])[]): string | undefined {
  const tells = ([word]: readonly [string, string]) =>
    !STOP_WORDS.has(word) && !GENERIC_WORDS.has(word);
  const span = typed.slice(typed.findIndex(tells), typed.findLastIndex(tells) + 1);
  return span.length > 1 && !span.some(([word]) => EQUIVALENTS_BY_WORD.has(word))
    ? phrase(span.map(([, term]) => foldApostrophes(term)).join(' '))
    : undefined;
}

/** The same FTS5 expression, looked for in these columns only. It doesn't parse without the parentheses. */
export const within = (columns: readonly string[], match: string) =>
  `{${columns.join(' ')}} : (${match})`;

/** Undefined when the text holds no letter or digit. */
export function buildSearchQuery(text: string): SearchQuery | undefined {
  const typed = splitTerms(text)
    .map((term) => [wordOf(term), term] as const)
    .filter(([word]) => word !== '');
  const words = new Map(typed);
  const meaningful = [...words].filter(([word]) => !STOP_WORDS.has(word));
  const terms = (meaningful.length > 0 ? meaningful : [...words]).map(([word, term]) => {
    const group = EQUIVALENTS_BY_WORD.get(word);
    return {
      text: term,
      match: group ? anyOf(group) : matchOf(term),
      isGeneric: GENERIC_WORDS.has(word),
    };
  });
  return terms.length > 0
    ? { terms, match: terms.map(({ match }) => match).join(' AND '), together: phraseOf(typed) }
    : undefined;
}

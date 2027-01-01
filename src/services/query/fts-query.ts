/**
 * @fileoverview Turns caller text into an FTS5 query. Every term reaches FTS5 as
 * a quoted phrase, so no caller text is ever read as query syntax.
 * @module services/query/fts-query
 */

import {
  ACCESSIBILITY_TOKEN,
  foldApostrophes,
  INDEX_PREFIX,
  isAccessibility,
  joinApostrophes,
  stateToken,
} from '@/services/directory/schema.js';
import { parseState, type StateCode } from '@/services/directory/state-locator.js';

/** One required term. */
export interface SearchTerm {
  /** True for `campground`, which is in so many names that it doesn't tell one from another. */
  isGeneric: boolean;
  /** The FTS5 expression it runs as. */
  match: string;
  /** The text-only alternative retains the caller's name and phrase ranking. */
  state?: { code: StateCode; literal: string };
  /** As the caller wrote it. */
  text: string;
}

/** A query FTS5 can run. */
export interface SearchQuery {
  /** Every term joined with `AND`. */
  match: string;
  terms: readonly SearchTerm[];
  /** Before stop words and repetitions are removed, for spelling suggestions. */
  text: string;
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

/** Spellings RIDB uses interchangeably. Either one finds the other. */
const EQUIVALENTS: readonly (readonly string[])[] = [
  ['mt', 'mount'],
  ['st', 'saint'],
  ['ft', 'fort'],
  ['cg', 'campground'],
];
const EQUIVALENTS_BY_WORD: ReadonlyMap<string, readonly string[]> = new Map(
  EQUIVALENTS.flatMap((group) => group.map((word) => [word, group] as const)),
);

/**
 * What signs and maps shorten, and what it stands for: the designations of
 * federal units, then words. Only the short form widens a search, so `national`
 * typed in full stays as typed. The index stems words, so `historic` finds
 * `Historical` and a singular its plural, and drops `&`, which leaves
 * `wild scenic river` of a name with one.
 */
const SHORT_FORMS: ReadonlyMap<string, readonly string[]> = new Map([
  ['nf', ['national forest']],
  ['np', ['national park']],
  ['npp', ['national park and preserve', 'national park preserve']],
  ['npres', ['national preserve']],
  ['nwr', ['national wildlife refuge']],
  ['nra', ['national recreation area']],
  ['nrra', ['national river and recreation area', 'national river recreation area']],
  ['nm', ['national monument']],
  ['nvm', ['national volcanic monument']],
  ['nmem', ['national memorial']],
  ['ns', ['national seashore']],
  ['nl', ['national lakeshore']],
  ['nhp', ['national historic park']],
  ['nhs', ['national historic site']],
  ['nht', ['national historic trail']],
  ['nst', ['national scenic trail']],
  ['nrt', ['national recreation trail']],
  ['nb', ['national battlefield']],
  ['nbp', ['national battlefield park']],
  ['nmp', ['national military park']],
  ['nr', ['national river']],
  ['nsr', ['national scenic river', 'national scenic riverway']],
  ['wsr', ['wild and scenic river', 'wild scenic river']],
  ['nca', ['national conservation area']],
  ['nha', ['national heritage area']],
  ['nsa', ['national scenic area']],
  ['ng', ['national grassland']],
  ['nms', ['national marine sanctuary']],
  ['nerr', ['national estuarine research reserve']],
  ['nfh', ['national fish hatchery']],
  ['wsa', ['wilderness study area']],
  ['wma', ['wildlife management area']],
  ['srma', ['special recreation management area']],
  ['acec', ['area of critical environmental concern']],
  ['natl', ['national']],
  ['mtn', ['mountain']],
  ['mtns', ['mountain']],
  ['pt', ['point']],
  ['rec', ['recreation']],
  ['th', ['trailhead']],
  ['tr', ['trail']],
]);

/** Longest first, so National Park and Preserve gets NPP before NP. */
const DESIGNATIONS = Map.groupBy(
  [...SHORT_FORMS]
    .flatMap(([short, forms]) =>
      forms.map((form) => ({ short: short.toUpperCase(), words: form.split(' ') })),
    )
    .sort((a, b) => b.words.length - a.words.length),
  ({ words }) => words[0],
);

/**
 * Try one substitution at a time, then whole designations and contractions
 * together. Offsets into the original spelling keep repeated words, stop words
 * and marks beside the replacement, as in `Ochoco NF-Ochoco East`.
 */
export function* shortenedQueries(text: string): Generator<string> {
  const tokens = Array.from(text.matchAll(/[\p{L}\p{M}\p{N}]+/gu), ({ 0: raw, index }) => ({
    start: index,
    end: index + raw.length,
    word: wordOf(raw),
  }));
  const changes = tokens.flatMap(({ start, word }, i) => {
    const candidates =
      DESIGNATIONS.get(word) ??
      (word.endsWith('s') ? DESIGNATIONS.get(word.slice(0, -1)) : undefined);
    return (candidates ?? []).flatMap(({ words, short }) => {
      const matches = words.every((word, j) => {
        const typed = tokens[i + j]?.word;
        return (
          typed === word ||
          (j === words.length - 1 && typed === `${word}s`) ||
          (word === 'historic' && typed === 'historical') ||
          (word === 'recreation' && typed === 'recreational')
        );
      });
      const last = tokens[i + words.length - 1];
      return matches && last
        ? [{ start, end: last.end, short, contraction: words.length === 1 }]
        : [];
    });
  });
  if (!changes.length) return;
  // Try each short form once even when a word repeats. Natl Rec Area is also a spelling of NRA.
  const groups = Map.groupBy(changes, ({ short }) => short);
  const trials = new Set<string>();
  const trialsByForm = [
    ...groups.values(),
    changes,
    changes.filter((change) => change.contraction),
  ];
  // MTN and MTNS both expand to mountain and either may sit beside another abbreviation.
  if (groups.has('MTNS')) trialsByForm.push(changes.filter((change) => change.short !== 'MTN'));
  for (const group of trialsByForm) {
    let at = 0;
    const result: string[] = [];
    for (const { start, end, short } of group) {
      if (start < at) continue;
      result.push(text.slice(at, start), short);
      at = end;
    }
    result.push(text.slice(at));
    if (at) trials.add(result.join(''));
  }
  yield* trials;
}

/** An FTS5 string. Punctuation inside splits as it did in the index: `D'Alene` is `d alene`. */
const phrase = (text: string) => `"${text.replaceAll('"', '""')}"`;

const anyOf = (texts: readonly string[]) => `(${texts.map(phrase).join(' OR ')})`;

/** Letters and digits only, without case or accents. Terms with the same one ask for the same thing. */
const wordOf = (term: string) =>
  foldApostrophes(term)
    .normalize('NFD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

/** What in a term can be a short form: `N.M.` and `Nat'l` are one, and `Mtns-Desert` is two words. */
const partsOf = (term: string): string[] =>
  SHORT_FORMS.has(wordOf(term)) ? [term] : foldApostrophes(term).split(/[^\p{L}\p{M}\p{N}'.]+/u);

/**
 * The parts as one text with each short form as a plain word, then written out,
 * once for each way it is published. Nothing when no part is a short form.
 */
function writeOut(parts: readonly string[]): string[] {
  const forms = parts.map((part) => {
    const word = wordOf(part);
    const long = SHORT_FORMS.get(word);
    return long ? [word, ...long] : [];
  });
  const most = Math.max(...forms.map(({ length }) => length));
  return Array.from({ length: most }, (_, i) =>
    parts.map((part, at) => forms[at]?.[i] ?? forms[at]?.[1] ?? part).join(' '),
  );
}

/** A term with an apostrophe inside is looked for both apart and as one word, since either may be published. */
function asTyped(term: string): string {
  const apart = foldApostrophes(term);
  // Only a possessive typed as two words has a space; see `splitTerms`. Its s may also be an initial.
  const [word = '', s] = apart.split(' ');
  if (s !== undefined) return `(${phrase(word + s)} OR (${phrase(word)} AND ${phrase(s)}))`;
  const joined = joinApostrophes(apart);
  return joined === apart ? phrase(apart) : anyOf([apart, joined]);
}

/** The FTS5 expression a term runs as. */
function matchOf(word: string, term: string): string {
  const tokens = term.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  if (tokens.some(isAccessibility)) {
    const required = tokens.map((token) =>
      isAccessibility(token) ? phrase(ACCESSIBILITY_TOKEN) : matchOf(wordOf(token), token),
    );
    return required.length > 1 ? `(${required.join(' AND ')})` : required.join('');
  }
  const group = EQUIVALENTS_BY_WORD.get(word);
  if (group) return anyOf(group);
  const written = writeOut(partsOf(term));
  if (written.length === 0) return asTyped(term);
  // With a mark inside, as in `N.M.`, it is other words to the index than `nm`.
  const isOneWord = tokens.length === 1;
  return isOneWord ? anyOf(written) : `(${written.map(phrase).join(' OR ')} OR ${asTyped(term)})`;
}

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

/** The short forms in a query, as plain words, each with the words it stands for. */
export const shortFormsIn = ({ terms }: SearchQuery): ReadonlyMap<string, string> =>
  new Map(
    terms.flatMap(({ text }) =>
      partsOf(text).flatMap((part) => {
        const word = wordOf(part);
        const written = SHORT_FORMS.get(word)?.[0];
        return written ? [[word, written] as const] : [];
      }),
    ),
  );

/**
 * Everything typed from the first to the last word that tells one record from
 * another, as one phrase: a name says `Lake of the Woods`, not `Lake Woods`.
 * With a short form in it, the phrase written out counts as well. Undefined for
 * a lone word, and for a text with one of two equal spellings, whose phrase
 * would tell `Mt. Whitney` from `Mount Whitney`.
 */
function phraseOf(typed: readonly (readonly [word: string, term: string])[]): string | undefined {
  const tells = ([word]: readonly [string, string]) =>
    !STOP_WORDS.has(word) && !GENERIC_WORDS.has(word);
  const span = typed.slice(typed.findIndex(tells), typed.findLastIndex(tells) + 1);
  if (span.length < 2 || span.some(([word]) => EQUIVALENTS_BY_WORD.has(word))) return undefined;
  const text = span.map(([, term]) => foldApostrophes(term)).join(' ');
  const written = writeOut(span.flatMap(([, term]) => partsOf(term)));
  return written.length > 0 ? anyOf([text, ...written]) : phrase(text);
}

/** The same FTS5 expression, looked for in these columns only. It doesn't parse without the parentheses. */
export const within = (columns: readonly string[], match: string) =>
  `{${columns.join(' ')}} : (${match})`;

type TypedWord = readonly [word: string, term: string];

/**
 * Resolve before removing stop words or duplicates. "District of Columbia" needs
 * its "of", and "West Virginia" must get the first chance at "Virginia".
 */
function stateAt(
  typed: readonly TypedWord[],
  at: number,
  last: number,
): { code: StateCode; size: number } | undefined {
  const [word, text] = typed[at] as TypedWord;
  // The longest accepted name is United States Virgin Islands.
  if (word.length > 2 || word === 'us') {
    const parts = typed.slice(at, at + 4).map(([part]) => part);
    while (parts.length) {
      const code = parseState(parts.join(' '));
      if (code) return { code, size: parts.length };
      parts.pop();
    }
  }
  if (at === last && word.length === 2 && text === text.toUpperCase()) {
    const code = parseState(word);
    if (code) return { code, size: 1 };
  }
  return undefined;
}

/** Undefined when the text holds no letter or digit. */
export function buildSearchQuery(text: string): SearchQuery | undefined {
  const typed = splitTerms(text.replaceAll(INDEX_PREFIX, ' '))
    .map((term) => [wordOf(term), term] as const)
    .filter(([word]) => word !== '');
  const last = typed.findLastIndex(([word]) => !GENERIC_WORDS.has(word));
  const dropStops = typed.some(([word]) => !STOP_WORDS.has(word));
  const words = new Map<string, SearchTerm>();
  for (let i = 0; i < typed.length; i++) {
    const [word, term] = typed[i] as TypedWord;
    // A trailing IN has always been optional in a longer query.
    if (dropStops && STOP_WORDS.has(word)) continue;
    const state = stateAt(typed, i, last);
    if (!state) {
      words.set(word, {
        text: term,
        match: matchOf(word, term),
        isGeneric: GENERIC_WORDS.has(word),
      });
      continue;
    }
    const { code, size } = state;
    const span = typed.slice(i, i + size);
    const literal = span
      .filter(([part]) => !dropStops || !STOP_WORDS.has(part))
      .map(([part, raw]) => matchOf(part, raw))
      .join(' AND ');
    words.set(span.map(([part]) => part).join(' '), {
      state: { code, literal },
      text: span.map(([, raw]) => raw).join(' '),
      match: `(${literal} OR state:${phrase(stateToken(code))})`,
      isGeneric: false,
    });
    i += size - 1;
  }
  const terms = [...words.values()];
  return terms.length > 0
    ? {
        text,
        terms,
        match: terms.map(({ match }) => match).join(' AND '),
        together: phraseOf(typed),
      }
    : undefined;
}

/**
 * @fileoverview Suggests another spelling for a query that matched nothing, and
 * for one that only matched records called something else. The words of record
 * and area names are the dictionary, and a suggestion is given only when the
 * whole respelled query matches something. Its count is what the same call
 * finds with it. The search itself is never widened.
 * @module services/query/spelling
 */

import type { Directory } from '@/services/directory/directory-store.js';
import type { ReadHandle } from '@/services/directory/read-only-handle.js';
import { foldApostrophes, joinApostrophes, SEARCH_INDEXES } from '@/services/directory/schema.js';
import {
  type Candidate,
  countSearchMatches,
  describeStateCodes,
  type Finder,
  rowidsOf,
  sortOut,
} from './filters.js';
import {
  buildSearchQuery,
  type SearchQuery,
  type SearchTerm,
  shortenedQueries,
  shortFormsIn,
  tellingTerms,
  within,
} from './fts-query.js';

/** A shorter word is within one change of too many others. */
const MIN_LETTERS = 4;
/** Letters a word needs before two changes still leave it recognizable. */
const LONG_WORD = 8;
/** Characters a finder's `query` can have. A longer spelling couldn't be passed back. */
const MAX_QUERY_LENGTH = 200;

/** Words as the index compares them, without case or accents. */
const tokensOf = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** A text's words. One with an apostrophe inside is one word, as it is when typed without. */
const wordsOf = (text: string) => tokensOf(joinApostrophes(foldApostrophes(text)));

/** A term's words run together, as names are compared. */
const runTogether = ({ text }: SearchTerm) => wordsOf(text).join('');

/** Insertions, deletions, substitutions, and swaps of neighbours that turn one word into another. */
function editDistance(a: string, b: string, allowed: number): number {
  let beforeLast: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let least = i;
    for (let j = 1; j <= b.length; j++) {
      const isSame = a[i - 1] === b[j - 1];
      let cost = Math.min(
        (last[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (last[j - 1] as number) + (isSame ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        cost = Math.min(cost, (beforeLast[j - 2] as number) + 1);
      }
      row.push(cost);
      least = Math.min(least, cost);
    }
    if (least > allowed) return least;
    beforeLast = last;
    last = row;
  }
  return last[b.length] as number;
}

/** What names are made of. */
interface Vocabulary {
  /** `bigmeadows` to `big meadows`: neighbours that people run together. */
  joined: ReadonlyMap<string, string>;
  /** Activity and amenity terms have meanings of their own even in a place query. */
  protectedWords: ReadonlySet<string>;
  /** Each word, with how many names hold it. */
  words: ReadonlyMap<string, number>;
}

function readVocabulary({ handle }: Directory, { from, scope, table }: Finder): Vocabulary {
  const parents =
    table === 'tour' || table === 'permit_entry'
      ? ` UNION ALL SELECT name FROM facility WHERE id IN (SELECT facility_id FROM ${table})`
      : '';
  const names = handle
    .prepare<{ name: string }>(
      `SELECT ${table}.name AS name FROM ${from} WHERE ${scope} UNION ALL SELECT name FROM area${parents}`,
    )
    .all();
  const joined = new Map<string, string>();
  const words = new Map<string, number>();
  for (const { name } of names) {
    const own = wordsOf(name);
    // The parts of `d'Alene` too, since the index has both.
    const held = new Set([...own, ...tokensOf(foldApostrophes(name))]);
    for (const word of held) words.set(word, (words.get(word) ?? 0) + 1);
    own.forEach((word, i) => {
      const next = own[i + 1];
      if (next === undefined || word.length + next.length < MIN_LETTERS) return;
      joined.set(word + next, `${word} ${next}`);
    });
  }
  const labels = handle
    .prepare<{ name: string }>('SELECT name FROM activity UNION SELECT name FROM attribute')
    .all();
  return { joined, words, protectedWords: new Set(labels.flatMap(({ name }) => wordsOf(name))) };
}

/** Each finder's vocabulary, dropped with its generation. */
const vocabularies = new WeakMap<ReadHandle, Map<Finder, Vocabulary>>();

function vocabularyOf(directory: Directory, finder: Finder): Vocabulary {
  let byFinder = vocabularies.get(directory.handle);
  if (!byFinder) {
    byFinder = new Map();
    vocabularies.set(directory.handle, byFinder);
  }
  let vocabulary = byFinder.get(finder);
  if (!vocabulary) {
    vocabulary = readVocabulary(directory, finder);
    byFinder.set(finder, vocabulary);
  }
  return vocabulary;
}

/** Closest first, the most used of equals. A word in use is nearest to itself. */
function nearWords(word: string, { words }: Vocabulary) {
  const near: { distance: number; uses: number; word: string }[] = [];
  if (word.length < MIN_LETTERS) return near;
  const allowed = word.length < LONG_WORD ? 1 : 2;
  for (const [candidate, uses] of words) {
    if (Math.abs(candidate.length - word.length) > allowed) continue;
    const distance = editDistance(word, candidate, allowed);
    if (distance > allowed) continue;
    near.push({ distance, uses, word: candidate });
  }
  return near.sort((a, b) => a.distance - b.distance || b.uses - a.uses);
}

function respell(term: SearchTerm, vocabulary: Vocabulary): string | undefined {
  const word = runTogether(term);
  return vocabulary.joined.get(word) ?? nearWords(word, vocabulary)[0]?.word;
}

/**
 * Every record the same call finds for another query, hidden and unplaced ones
 * included. With `none` its other filters are left out, and what isn't a filter
 * stays: the usage of the sites and `include_unlisted`.
 */
export type Rerun = (query: SearchQuery, filters?: 'none') => readonly Candidate[];

/** A search, and the way to ask the same call for another query. */
export interface QuerySearch {
  directory: Directory;
  finder: Finder;
  query: SearchQuery;
  rerun: Rerun;
}

/** A query in another spelling, and how many records the same call shows for it. */
export interface Respelling {
  count: number;
  text: string;
}

/** A spelling for a query that matched nothing. */
export interface MissRespelling extends Respelling {
  /**
   * The records `count` is of: those the same call shows; when it shows none,
   * those it shows without its other filters; or else those it leaves out
   * whatever the filters, such as unlisted ones and those with sites of another
   * usage.
   */
  counted: 'filtered' | 'left out' | 'shown';
  /** A suggested short form may be a state code in the matching record. */
  notices?: string[];
}

/** Some neighbouring terms of a query, written another way. */
interface Change {
  /** The place of the first. */
  at: number;
  /** How many terms it replaces. */
  terms: number;
  text: string;
}

/** The query's texts with the changes made. One that overlaps an earlier one is left out of `made`. */
function rewrite(
  texts: readonly string[],
  changes: readonly Change[],
): { made: Change[]; text: string } {
  const made: Change[] = [];
  const written: string[] = [];
  for (let at = 0; at < texts.length; ) {
    const change = changes.find((one) => one.at === at);
    if (change) made.push(change);
    written.push(change?.text ?? (texts[at] as string));
    at += change?.terms ?? 1;
  }
  return { made, text: written.join(' ') };
}

/** Two neighbouring words as one. */
const joinsOf = (words: readonly string[], isInUse: (word: string) => boolean): Change[] =>
  words.slice(0, -1).flatMap((word, at) => {
    const text = word + (words[at + 1] as string);
    return isInUse(text) ? [{ at, terms: 2, text }] : [];
  });

/** One word as the two that names have side by side. */
const splitsOf = (words: readonly string[], { joined }: Vocabulary): Change[] =>
  words.flatMap((word, at) => {
    const text = joined.get(word);
    return text === undefined ? [] : [{ at, terms: 1, text }];
  });

/**
 * The query with words run together or split, when the same call then shows
 * something. One change is tried at a time, and then several at once.
 */
function rejoinQuery({ directory, finder, query, rerun }: QuerySearch): MissRespelling | undefined {
  const { terms } = query;
  const { handle } = directory;
  const vocabulary = vocabularyOf(directory, finder);
  const isInUse = (word: string) => {
    // Two numbers side by side are two numbers.
    const search = /\P{N}/u.test(word) ? buildSearchQuery(word) : undefined;
    return search !== undefined && countSearchMatches(handle, finder, search.match) > 0;
  };
  const texts = terms.map(({ text }) => text);
  const words = terms.map(runTogether);
  const joins = [
    ...joinsOf(words, isInUse),
    // `cotton-wood` is one term of two words.
    ...terms.flatMap(({ text }, at): Change[] => {
      const word = words[at] as string;
      return wordsOf(text).length > 1 && isInUse(word) ? [{ at, terms: 1, text: word }] : [];
    }),
  ];
  const splits = splitsOf(words, vocabulary).filter(({ at }) => !terms[at]?.isGeneric);
  const trials = [
    ...[...joins, ...splits].map((change) => [change]),
    ...[joins, splits, [...joins, ...splits]].filter(({ length }) => length > 1),
  ];
  for (const changes of trials) {
    const { made, text } = rewrite(texts, changes);
    const search = text.length > MAX_QUERY_LENGTH ? undefined : buildSearchQuery(text);
    if (!search) continue;
    // A name written as two words has them side by side. Far apart in a text they are two other words.
    const apart = made.filter((change) => splits.includes(change));
    const named = rowidsOf(
      handle,
      finder.search,
      [search.match, ...apart.map((change) => `"${change.text}"`)].join(' AND '),
    );
    // Far cheaper than the call, which may go through the sites of every match.
    if (named.size === 0) continue;
    const { shown } = sortOut(rerun(search));
    if (shown.some(({ rowid }) => named.has(rowid))) {
      return { count: shown.length, counted: 'shown', text };
    }
  }
  return undefined;
}

/**
 * Another spelling for a query that matched nothing: with words run together or
 * split, abbreviated, or with each unmatched word put right. Undefined when no form of it
 * matches, or when an unmatched word has no near spelling.
 */
export function respellQuery(
  search: QuerySearch,
  isUnmatched: (term: SearchTerm) => boolean,
): MissRespelling | undefined {
  return (
    tryShortForms(search) ??
    rejoinQuery(search) ??
    correctUnmatched(search, isUnmatched) ??
    correctName(search, new Set())
  );
}

/** Prefer an abbreviated trail name over an incidental mention of "trail head". */
function tryShortForms(
  { directory, finder, query, rerun }: QuerySearch,
  answered?: ReadonlySet<number>,
): MissRespelling | undefined {
  for (const text of shortenedQueries(query.text)) {
    const shorter = buildSearchQuery(text);
    if (!shorter) continue;
    const forms = shortFormsIn(shorter);
    const trail = forms.has('th') || forms.has('tr');
    if (answered && !trail) continue;
    if (trail) {
      const named = namedMatch({ directory, finder, query: shorter, rerun }, answered ?? new Set());
      if (named) return named;
      continue;
    }
    if (!countSearchMatches(directory.handle, finder, shorter.match)) continue;
    const { shown } = sortOut(rerun(shorter));
    if (shown.length)
      return {
        count: shown.length,
        counted: 'shown',
        text,
        notices: describeStateCodes(shorter, 'suggestion'),
      };
  }
  return undefined;
}

function correctUnmatched(
  search: QuerySearch,
  isUnmatched: (term: SearchTerm) => boolean,
): MissRespelling | undefined {
  const { directory, finder, query, rerun } = search;
  // A place can have no records here. Correcting “Washington DC” to “Washington” changes states.
  const needsSpelling = (term: SearchTerm) => !term.state && isUnmatched(term);
  if (!query.terms.some(needsSpelling)) return undefined;

  const vocabulary = vocabularyOf(directory, finder);
  const texts = query.terms.map((term) =>
    needsSpelling(term) ? respell(term, vocabulary) : term.text,
  );
  const text = texts.join(' ');
  const respelled = buildSearchQuery(text);
  if (texts.includes(undefined) || text.length > MAX_QUERY_LENGTH || !respelled) return undefined;
  const { shown } = sortOut(rerun(respelled));
  if (shown.length > 0) return { count: shown.length, counted: 'shown', text };
  const both = rejoinQuery({ ...search, query: respelled });
  if (both) return both;
  const unfiltered = sortOut(rerun(respelled, 'none')).shown.length;
  if (unfiltered > 0) return { count: unfiltered, counted: 'filtered', text };
  const count = countSearchMatches(directory.handle, finder, respelled.match);
  return count > 0 ? { count, counted: 'left out', text } : undefined;
}

/** A search that matched something, for {@link respellName}. */
export interface NameSearch extends QuerySearch {
  /** Every record that matched, hidden and unplaced ones included. */
  matched: readonly Candidate[];
}

const matchesOf = (query: SearchQuery) => tellingTerms(query).map(({ match }) => match);

/** A new result must hold every telling word in one name, never a patchwork of unrelated names. */
function namedMatch(
  { directory, finder, query, rerun }: QuerySearch,
  answered: ReadonlySet<number>,
): MissRespelling | undefined {
  const { columns } = SEARCH_INDEXES[finder.search];
  const fields = ['name', 'area_name', 'facility_name'].filter((key) =>
    Object.hasOwn(columns, key),
  );
  const match = matchesOf(query).join(' AND ');
  const named = rowidsOf(
    directory.handle,
    finder.search,
    fields.map((field) => `(${within([field, 'state'], match)})`).join(' OR '),
  );
  if (!named.size) return undefined;
  const { shown } = sortOut(rerun(query));
  if (!shown.some(({ rowid }) => named.has(rowid) && !answered.has(rowid))) return undefined;
  return {
    count: shown.length,
    text: query.text,
    counted: 'shown',
    notices: describeStateCodes(query, 'suggestion'),
  };
}

/** Try a word that is in use elsewhere only with enough context to identify one place. */
function correctName(
  search: QuerySearch,
  answered: ReadonlySet<number>,
): MissRespelling | undefined {
  const { directory, finder, query } = search;
  const terms = query.terms.filter((term) => !term.isGeneric && !term.state);
  if (terms.length < 2) return undefined;
  const vocabulary = vocabularyOf(directory, finder);
  const original = new Set(terms.map(runTogether));
  const trials = terms.flatMap((term) => {
    const word = runTogether(term);
    if (word.length < 5 || vocabulary.protectedWords.has(word)) return [];
    return nearWords(word, vocabulary)
      .filter((candidate) => !original.has(candidate.word))
      .map((candidate) => ({ ...candidate, term }));
  });
  for (const { term, word } of trials.sort((a, b) => a.distance - b.distance || b.uses - a.uses)) {
    const text = query.terms.map((t) => (t === term ? word : t.text)).join(' ');
    const alternate = text.length <= MAX_QUERY_LENGTH && buildSearchQuery(text);
    if (!alternate) continue;
    const named = namedMatch({ ...search, query: alternate }, answered);
    if (named) return named;
  }
  return undefined;
}

/**
 * Another spelling for a query when no record it matched is called what it says.
 * The name, the place's name, the town, and the kind all count as what a record
 * is called. The other spelling has to be the name of a record that the answer
 * lacks.
 */
export function respellName(search: NameSearch): Respelling | undefined {
  const { directory, finder, matched, query, rerun } = search;
  const { handle } = directory;
  const { identityColumns, townColumns } = SEARCH_INDEXES[finder.search];
  const called = within(
    [...identityColumns, ...townColumns, 'state'],
    matchesOf(query).join(' AND '),
  );
  const isCalled = rowidsOf(handle, finder.search, called);
  if (matched.some(({ rowid }) => isCalled.has(rowid))) return undefined;

  const answered = new Set(matched.map(({ rowid }) => rowid));
  const trail = tryShortForms(search, answered);
  if (trail) return trail;
  for (const text of otherSpellings(search)) {
    const respelled = buildSearchQuery(text);
    if (!respelled) continue;
    const matches = matchesOf(respelled);
    const named = rowidsOf(
      handle,
      finder.search,
      `(${within([...identityColumns, 'state'], matches.join(' AND '))}) AND (${within(['name'], matches.join(' OR '))})`,
    );
    if (named.size === 0) continue;
    const found = sortOut(rerun(respelled)).shown;
    if (found.some(({ rowid }) => named.has(rowid) && !answered.has(rowid))) {
      return { count: found.length, text };
    }
  }
  return correctName(search, answered);
}

/** Two neighbouring words as one, then one word as two, then one misspelled word put right. */
function* otherSpellings({ directory, finder, query }: NameSearch): Generator<string> {
  const { terms } = query;
  const vocabulary = vocabularyOf(directory, finder);
  const texts = terms.map(({ text }) => text);
  const words = terms.map(runTogether);
  const joins = joinsOf(words, (word) => vocabulary.words.has(word));
  for (const change of [...joins, ...splitsOf(words, vocabulary)]) {
    yield rewrite(texts, [change]).text;
  }
  const { columns: all, identityColumns, townColumns } = SEARCH_INDEXES[finder.search];
  // Keywords hold agency codes such as POCA, which no name has and nobody misspelled.
  const columns = [...identityColumns, ...townColumns, ...('keywords' in all ? ['keywords'] : [])];
  const isKnown = ({ isGeneric, match, state }: SearchTerm, i: number) =>
    isGeneric ||
    state !== undefined ||
    vocabulary.words.has(words[i] as string) ||
    countSearchMatches(directory.handle, finder, within(columns, match)) > 0;
  const misspelled = findMisspelled(terms, isKnown);
  if (misspelled === undefined) return;
  const nearest = nearWords(words[misspelled] as string, vocabulary)[0]?.word;
  // One of the query's own words is no news, itself included.
  if (nearest === undefined || words.includes(nearest)) return;
  // A word that more records say than are named the other is meant as it is: "biking", not "hiking".
  const says = countSearchMatches(
    directory.handle,
    finder,
    (terms[misspelled] as SearchTerm).match,
  );
  if (says < countSearchMatches(directory.handle, finder, within(['name'], `"${nearest}"`))) {
    yield texts.with(misspelled, nearest).join(' ');
  }
}

/**
 * The place of the one word that no record is called by. A word alone may be
 * meant as it is, and with two such words the query isn't one name misspelled.
 */
function findMisspelled(
  terms: readonly SearchTerm[],
  isKnown: (term: SearchTerm, i: number) => boolean,
): number | undefined {
  if (terms.length < 2) return undefined;
  const first = terms.findIndex((term, i) => !isKnown(term, i));
  if (first < 0) return undefined;
  return terms.every((term, i) => i <= first || isKnown(term, i)) ? first : undefined;
}

/**
 * @fileoverview Suggests another spelling for a query with a word no record
 * has, and for one that only matched records called something else. The words of
 * record and area names are the dictionary, and a suggestion is given only when
 * the whole respelled query matches something. The search itself is never
 * widened.
 * @module services/query/spelling
 */

import type { Directory } from '@/services/directory/directory-store.js';
import type { ReadHandle } from '@/services/directory/read-only-handle.js';
import {
  foldApostrophes,
  joinApostrophes,
  SEARCH_INDEXES,
  type SearchTable,
} from '@/services/directory/schema.js';
import { type Candidate, countSearchMatches, type Finder } from './filters.js';
import {
  buildSearchQuery,
  type SearchQuery,
  type SearchTerm,
  tellingTerms,
  within,
} from './fts-query.js';

/** A shorter word is within one change of too many others. */
const MIN_LETTERS = 4;
/** Letters a word needs before two changes still leave it recognizable. */
const LONG_WORD = 8;

/** Words as the index compares them, without case or accents. */
const tokensOf = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** A text's words. One with an apostrophe inside is one word, as it is when typed without. */
const wordsOf = (text: string) => tokensOf(joinApostrophes(foldApostrophes(text)));

/** Insertions, deletions, substitutions, and swaps of neighbours that turn one word into another. */
function editDistance(a: string, b: string): number {
  let beforeLast: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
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
    }
    beforeLast = last;
    last = row;
  }
  return last[b.length] as number;
}

/** What names are made of. */
interface Vocabulary {
  /** `bigmeadows` to `big meadows`: neighbours that people run together. */
  joined: ReadonlyMap<string, string>;
  /** Each word, with how many names hold it. */
  words: ReadonlyMap<string, number>;
}

function readVocabulary({ handle }: Directory, { from, scope, table }: Finder): Vocabulary {
  const names = handle
    .prepare<{ name: string }>(
      `SELECT ${table}.name AS name FROM ${from} WHERE ${scope} UNION ALL SELECT name FROM area`,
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
  return { joined, words };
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

/** The nearest word in use, the most used of equals. A word in use is nearest to itself. */
function nearestWord(word: string, { words }: Vocabulary): string | undefined {
  if (word.length < MIN_LETTERS) return undefined;
  const allowed = word.length < LONG_WORD ? 1 : 2;
  let best: { distance: number; uses: number; word: string } | undefined;
  for (const [candidate, uses] of words) {
    if (Math.abs(candidate.length - word.length) > allowed) continue;
    const distance = editDistance(word, candidate);
    if (distance > allowed) continue;
    if (!best || distance < best.distance || (distance === best.distance && uses > best.uses)) {
      best = { distance, uses, word: candidate };
    }
  }
  return best?.word;
}

function respell(text: string, vocabulary: Vocabulary): string | undefined {
  const word = wordsOf(text).join('');
  return vocabulary.joined.get(word) ?? nearestWord(word, vocabulary);
}

/** A query in another spelling, and how many records it matches. */
export interface Respelling {
  count: number;
  text: string;
}

/**
 * The query with each unmatched word respelled, and how many of the finder's
 * records match it whatever the other filters say. Undefined when a word has no
 * near spelling, or when the respelled query matches nothing either.
 */
export function respellQuery(
  directory: Directory,
  finder: Finder,
  terms: readonly SearchTerm[],
  isUnmatched: (term: SearchTerm) => boolean,
): Respelling | undefined {
  const vocabulary = vocabularyOf(directory, finder);
  const respelled = terms.map((term) =>
    isUnmatched(term) ? respell(term.text, vocabulary) : term.text,
  );
  if (respelled.includes(undefined)) return undefined;
  const text = respelled.join(' ');
  const query = buildSearchQuery(text);
  if (!query) return undefined;
  const count = countSearchMatches(directory.handle, finder, query.match);
  return count > 0 ? { count, text } : undefined;
}

/** A search that matched something, for {@link respellName}. */
export interface NameSearch {
  directory: Directory;
  finder: Finder;
  /** Every record that matched, hidden and unplaced ones included. */
  matched: readonly Candidate[];
  query: SearchQuery;
  /** What the same call shows for another query. */
  rerun: (query: SearchQuery) => readonly Candidate[];
}

/** The rows an FTS5 expression matches. */
const rowidsOf = (handle: ReadHandle, search: SearchTable, match: string): ReadonlySet<number> =>
  new Set(
    handle
      .prepare<{ rowid: number }>(`SELECT rowid FROM ${search} WHERE ${search} MATCH ?`)
      .all(match)
      .map(({ rowid }) => rowid),
  );

const matchesOf = (query: SearchQuery) => tellingTerms(query).map(({ match }) => match);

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
  const called = within([...identityColumns, ...townColumns], matchesOf(query).join(' AND '));
  const isCalled = rowidsOf(handle, finder.search, called);
  if (matched.some(({ rowid }) => isCalled.has(rowid))) return undefined;

  const answered = new Set(matched.map(({ rowid }) => rowid));
  for (const text of otherSpellings(search)) {
    const respelled = buildSearchQuery(text);
    if (!respelled) continue;
    const matches = matchesOf(respelled);
    const named = rowidsOf(
      handle,
      finder.search,
      `(${within(identityColumns, matches.join(' AND '))}) AND (${within(['name'], matches.join(' OR '))})`,
    );
    if (named.size === 0) continue;
    const found = rerun(respelled);
    if (found.some(({ rowid }) => named.has(rowid) && !answered.has(rowid))) {
      return { count: found.length, text };
    }
  }
  return undefined;
}

/** Two neighbouring words as one, then one word as two, then one misspelled word put right. */
function* otherSpellings({ directory, finder, query }: NameSearch): Generator<string> {
  const { terms } = query;
  const vocabulary = vocabularyOf(directory, finder);
  const texts = terms.map(({ text }) => text);
  const words = texts.map((text) => wordsOf(text).join(''));
  for (const [i, word] of words.entries()) {
    const together = word + (words[i + 1] ?? '');
    if (i + 1 < words.length && vocabulary.words.has(together)) {
      yield texts.toSpliced(i, 2, together).join(' ');
    }
  }
  for (const [i, word] of words.entries()) {
    const apart = vocabulary.joined.get(word);
    if (apart) yield texts.with(i, apart).join(' ');
  }
  const { columns: all, identityColumns, townColumns } = SEARCH_INDEXES[finder.search];
  // Keywords hold agency codes such as POCA, which no name has and nobody misspelled.
  const columns = [...identityColumns, ...townColumns, ...('keywords' in all ? ['keywords'] : [])];
  const isKnown = ({ isGeneric, match }: SearchTerm, i: number) =>
    isGeneric ||
    vocabulary.words.has(words[i] as string) ||
    countSearchMatches(directory.handle, finder, within(columns, match)) > 0;
  const misspelled = findMisspelled(terms, isKnown);
  if (misspelled === undefined) return;
  const nearest = nearestWord(words[misspelled] as string, vocabulary);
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
  const isOnly = terms.every((term, i) => i <= first || isKnown(term, i));
  return first >= 0 && isOnly ? first : undefined;
}

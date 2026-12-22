/**
 * @fileoverview Suggests another spelling for a query with a word no record
 * has. The words of record and area names are the dictionary, and a suggestion
 * is given only when the whole respelled query matches something. The search
 * itself is never widened.
 * @module services/query/spelling
 */

import type { Directory } from '@/services/directory/directory-store.js';
import { foldPossessives } from '@/services/directory/schema.js';
import { countSearchMatches, type Finder } from './filters.js';
import { buildSearchQuery, type SearchTerm } from './fts-query.js';

/** A shorter word is within one change of too many others. */
const MIN_LETTERS = 4;
/** Letters a word needs before two changes still leave it recognizable. */
const LONG_WORD = 8;

const wordsOf = (text: string) =>
  foldPossessives(text)
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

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
  joined: Map<string, string>;
  /** Each word, with how many names hold it. */
  words: Map<string, number>;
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
    for (const word of new Set(own)) words.set(word, (words.get(word) ?? 0) + 1);
    own.forEach((word, i) => {
      const next = own[i + 1];
      if (next !== undefined) joined.set(word + next, `${word} ${next}`);
    });
  }
  return { joined, words };
}

/** The nearest word in use, the most used of equals. */
function respell(text: string, { joined, words }: Vocabulary): string | undefined {
  const word = wordsOf(text).join('');
  if (word.length < MIN_LETTERS) return undefined;
  const apart = joined.get(word);
  if (apart) return apart;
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
): { count: number; text: string } | undefined {
  const vocabulary = readVocabulary(directory, finder);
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

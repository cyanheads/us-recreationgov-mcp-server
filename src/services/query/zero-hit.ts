/**
 * @fileoverview Explains a search that matched nothing: the one filter whose
 * removal brings back the most records, the nearest record that passes the rest,
 * and what each search term matches alone. One pass over the near misses
 * answers all of it, never one query per filter.
 * @module services/query/zero-hit
 */

import type { Directory } from '@/services/directory/directory-store.js';
import {
  type Candidate,
  type Finder,
  filterNames,
  type PlaceFilters,
  readNames,
} from './filters.js';
import type { SearchQuery } from './fts-query.js';
import { joinNames, plural, roundMiles } from './phrasing.js';

/** What a finder's records are called. */
export interface Noun {
  many: string;
  one: string;
}

/** A record that one change to the filters would bring back. */
export interface NearMiss extends Candidate {
  /** Bit `n` set when dropping the `n`th filter makes it a match. */
  restoredBy: number;
}

/** How many of a query's terms are looked up one by one. */
const TERMS_CHECKED = 10;

/** For finders without filters of their own: a record is restored by the one filter it fails. */
export const asNearMisses = (candidates: readonly Candidate[]): NearMiss[] =>
  candidates.map((candidate) => ({ ...candidate, restoredBy: candidate.failed }));

const nearer = (a: Candidate | undefined, b: Candidate): Candidate =>
  (b.distanceMiles ?? Infinity) < (a?.distanceMiles ?? Infinity) ? b : (a ?? b);

/** The filter to drop, and what dropping it brings back. */
interface Remedy {
  count: number;
  filter: string;
  nearest?: Candidate;
}

/**
 * The filter whose removal restores the most records, the first of `names` on a
 * tie. Only filters `isOffered` accepts are considered.
 */
function bestRemedy(
  misses: readonly NearMiss[],
  names: readonly string[],
  isOffered: (filter: string) => boolean,
): Remedy | undefined {
  let best: Remedy | undefined;
  names.forEach((filter, bit) => {
    if (!isOffered(filter)) return;
    const restored = misses.filter(({ restoredBy }) => (restoredBy >> bit) & 1);
    if (restored.length <= (best?.count ?? 0)) return;
    const nearest = restored.reduce<Candidate | undefined>(nearer, undefined);
    best = { filter, count: restored.length, ...(nearest && { nearest }) };
  });
  return best;
}

/** Whole miles that reach a record: rounding up keeps the printed radius from missing it. */
const reachingRadius = (miles: number) => Math.ceil(miles);

/** What each term matches alone, among the finder's records. */
function describeTerms(
  { handle }: Directory,
  { from, scope, search: { table: index }, table }: Finder,
  { terms }: SearchQuery,
  noun: Noun,
): string {
  const count = handle.prepare<{ n: number }>(
    `SELECT count(*) AS n FROM ${from}
     WHERE ${scope} AND ${table}.rowid IN (SELECT rowid FROM ${index} WHERE ${index} MATCH ?)`,
  );
  const checked = terms.slice(0, TERMS_CHECKED);
  const counts = checked.map(
    ({ match, text }, i) =>
      `"${text}" matches ${i === 0 ? plural(count.get(match)?.n ?? 0, noun.one, noun.many) : (count.get(match)?.n ?? 0).toLocaleString('en-US')}`,
  );
  const scopeNote =
    terms.length > checked.length ? ` (the first ${checked.length} of ${terms.length} words)` : '';
  return `Alone, ${joinNames(counts)}${scopeNote}.`;
}

export interface ZeroHitContext {
  directory: Directory;
  filters: PlaceFilters;
  finder: Finder;
  /** Hidden records excluded: they don't come back when a filter goes. */
  misses: readonly NearMiss[];
  /** The bits of `restoredBy`; {@link filterNames} of the filters, then the finder's own. */
  names?: readonly string[];
  noun: Noun;
  /**
   * The filter that names records or their facilities by ID. The caller knows
   * what they asked about, so dropping it is suggested only when nothing else
   * helps, `query` included, and never when it is the only filter.
   */
  pinned?: string | undefined;
  /** A sentence on what was in reach, after "No campground matched." */
  scope?: string;
}

/** The notice for a search that matched nothing, as sentences. */
export function describeZeroHit({
  directory,
  filters,
  finder,
  misses,
  names = filterNames(filters),
  noun,
  pinned,
  scope,
}: ZeroHitContext): string[] {
  const { near, search } = filters;
  // `near` is never offered: the nearest record and its distance say more.
  // The words and the IDs go last: without them, most of what comes back is something else.
  const named = ['query', pinned];
  const remedy =
    bestRemedy(misses, names, (name) => name !== 'near' && !named.includes(name)) ??
    (names.length > 1
      ? (bestRemedy(misses, names, (name) => name === 'query') ??
        bestRemedy(misses, names, (name) => name === pinned))
      : undefined);
  const nearBit = names.indexOf('near');
  const nearest = near
    ? misses
        .filter(
          ({ distanceMiles, restoredBy }) =>
            distanceMiles !== undefined && (restoredBy >> nearBit) & 1,
        )
        .reduce<Candidate | undefined>(nearer, undefined)
    : undefined;
  const shown = [remedy?.nearest, nearest].flatMap((candidate) =>
    candidate ? [candidate.id] : [],
  );
  const nameById = readNames(directory, finder.table, shown);
  const nameOf = ({ id }: Candidate) => nameById.get(id) ?? id;

  const sentences = [`No ${noun.one} matched.`];
  if (scope) sentences.push(scope);
  if (remedy) {
    const { count, filter, nearest: closest } = remedy;
    const where =
      closest?.distanceMiles === undefined
        ? ''
        : `; the nearest is ${nameOf(closest)} at ${roundMiles(closest.distanceMiles)} miles`;
    sentences.push(`Without ${filter}, ${plural(count, 'matches', 'match')}${where}.`);
  } else if (names.filter((name) => name !== 'near').length > 1) {
    sentences.push(`Dropping any one filter${near ? ' but near' : ''} still leaves none.`);
  }
  if (near) sentences.push(...describeNearest(nearest, nameOf, noun, names.length > 1));
  if (search) sentences.push(describeTerms(directory, finder, search, noun));
  return sentences;
}

function describeNearest(
  nearest: Candidate | undefined,
  nameOf: (candidate: Candidate) => string,
  noun: Noun,
  hasOtherFilters: boolean,
): string[] {
  const kept = hasOtherFilters ? 'With every filter kept, the' : 'The';
  if (nearest?.distanceMiles === undefined) {
    return ['No wider radius finds one that passes the other filters.'];
  }
  const miles = nearest.distanceMiles;
  return [
    `${kept} nearest ${noun.one} is ${nameOf(nearest)} at ${roundMiles(miles)} miles; near.radius_miles: ${reachingRadius(miles)} reaches it.`,
  ];
}

/** `3 unlisted campgrounds match, including A, B, and C.` Up to three are named. */
export function describeHidden(
  directory: Directory,
  finder: Finder,
  hidden: readonly Candidate[],
  noun: Noun,
): string[] {
  if (hidden.length === 0) return [];
  const named = hidden.slice(0, 3);
  const names = readNames(
    directory,
    finder.table,
    named.map(({ id }) => id),
  );
  // Retired records often repeat a name.
  const list = joinNames([...new Set(named.map(({ id }) => names.get(id) ?? id))]);
  const count = plural(
    hidden.length,
    `unlisted ${noun.one} matches`,
    `unlisted ${noun.many} match`,
  );
  const pages = hidden.length === 1 ? 'It has no page' : 'They have no page';
  return [
    `${count}${hidden.length > named.length ? ', including ' : ': '}${list}. ${pages} today; repeat with include_unlisted: true.`,
  ];
}

/** How many matches an offset past the last one skipped. */
export const describePastEnd = (offset: number, total: number, noun: Noun) =>
  `Offset ${offset} is past the end: ${plural(total, `${noun.one} matches`, `${noun.many} match`)}.`;

/** Records `near` left out because they have no point. */
export const describeUnplaced = (count: number, noun: Noun): string[] =>
  count === 0
    ? []
    : [
        `${plural(count, `${noun.one} that passes the other filters has`, `${noun.many} that pass the other filters have`)} no published location, so near can't place ${count === 1 ? 'it' : 'them'}.`,
      ];

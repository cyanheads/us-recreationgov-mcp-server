/**
 * @fileoverview Explains a search that matched nothing: the one filter whose
 * removal brings back the most records, the nearest record that passes the rest,
 * and what each search term matches alone. One pass over the near misses
 * answers all of it, never one query per filter. Also explains what an answer
 * leaves out, and a name no match has.
 * @module services/query/zero-hit
 */

import { UNNAMED } from '@/services/directory/campsite-loader.js';
import type { Directory } from '@/services/directory/directory-store.js';
import { isInStateBounds, misreadings } from '@/services/directory/state-locator.js';
import {
  type Candidate,
  countSearchMatches,
  type Finder,
  filterNames,
  type Near,
  type PlaceFilters,
  readNames,
  rowidsOf,
} from './filters.js';
import { joinNames, plural, roundMiles } from './phrasing.js';
import {
  type MissRespelling,
  type NameSearch,
  type QuerySearch,
  type Rerun,
  respellName,
  respellQuery,
} from './spelling.js';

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

/** What each term matches alone, among the finder's records, and another spelling that matches. */
function describeTerms(search: QuerySearch, noun: Noun): string[] {
  const { directory, finder, query } = search;
  const { terms } = query;
  const checked = terms.slice(0, TERMS_CHECKED);
  const matches = new Map(
    checked.map((term) => [term, countSearchMatches(directory.handle, finder, term.match)]),
  );
  const counts = [...matches].map(
    ([{ text }, n], i) =>
      `"${text}" matches ${i === 0 ? plural(n, noun.one, noun.many) : n.toLocaleString('en-US')}`,
  );
  const respelled = respellQuery(search, (term) => matches.get(term) === 0);
  const scopeNote =
    terms.length > checked.length ? ` (the first ${checked.length} of ${terms.length} words)` : '';
  const scope = {
    area: 'Word counts ignore filters.',
    facility:
      noun.one === 'campground'
        ? 'Word counts cover the whole directory, including unlisted campgrounds and all site usages, regardless of filters.'
        : 'Word counts cover the whole directory, including unlisted records, regardless of filters.',
    permit_entry:
      'Word counts cover the whole directory, including entries of unlisted facilities, regardless of filters.',
    tour: 'Word counts cover the whole directory, including unlisted tours, regardless of filters.',
  }[finder.table];
  return [
    `Alone, ${joinNames(counts)}${scopeNote}.`,
    ...(respelled ? [describeRespelling(respelled, noun)] : []),
    ...(respelled?.notices ?? []),
    scope,
  ];
}

function describeRespelling({ count, counted, text }: MissRespelling, noun: Noun): string {
  const matches = `Spelled "${text}", the query matches ${plural(count, noun.one, noun.many)}`;
  switch (counted) {
    case 'shown':
      return `${matches}.`;
    case 'filtered':
      return `${matches}, but ${count === 1 ? "it doesn't" : 'none that'} pass the other filters.`;
    case 'left out':
      return `${matches} that this search leaves out.`;
  }
}

export interface ZeroHitContext {
  directory: Directory;
  filters: PlaceFilters;
  finder: Finder;
  /** A separate notice already names these matches and explains how to show them. */
  hiddenMatches: number;
  /** Hidden records excluded: they don't come back when a filter goes. */
  misses: readonly NearMiss[];
  /** The bits of `restoredBy`; {@link filterNames} of the filters, then the finder's own. */
  names?: readonly string[];
  noun: Noun;
  /**
   * ID filters, in the order to offer dropping them. Keep the caller's most
   * specific IDs until nothing else helps. Never drop the only filter.
   */
  pinned?: readonly string[] | undefined;
  rerun: Rerun;
  /** A sentence on what was in reach, after "No campground matched." */
  scope?: string;
}

/** The notice for a search that matched nothing, as sentences. */
export function describeZeroHit({
  directory,
  filters,
  finder,
  hiddenMatches,
  misses,
  names = filterNames(filters),
  noun,
  pinned = [],
  rerun,
  scope,
}: ZeroHitContext): string[] {
  const { near, search: query } = filters;
  // `near` is never offered: the nearest record and its distance say more.
  // The words and the IDs go last: without them, most of what comes back is something else.
  const named = ['query', ...pinned];
  let remedy = bestRemedy(misses, names, (name) => name !== 'near' && !named.includes(name));
  if (names.length > 1) {
    for (const filter of named) {
      if (remedy) break;
      remedy = bestRemedy(misses, names, (name) => name === filter);
    }
  }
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

  const sentences = hiddenMatches > 0 ? [] : [`No ${noun.one} matched.`];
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
  if (near) sentences.push(...describeNearest(near, nearest, nameOf, noun, names.length > 1));
  if (query) sentences.push(...describeTerms({ directory, finder, query, rerun }, noun));
  return sentences;
}

function describeNearest(
  near: Near,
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
  const found = `${kept} nearest ${noun.one} is ${nameOf(nearest)} at ${roundMiles(miles)} miles`;
  const intended = intendedPoint(near);
  return [
    intended
      ? `${found}. near may have a wrong sign, or its latitude and longitude swapped: latitude ${intended.lat}, longitude ${intended.lon} is within the range of US coordinates.`
      : `${found}; near.radius_miles: ${reachingRadius(miles)} reaches it.`,
  ];
}

/** The pair a point far from the states was probably meant to be: a wider radius is no help there. */
function intendedPoint({ latitude, longitude }: Near) {
  const point = { lat: latitude, lon: longitude };
  return isInStateBounds(point) ? undefined : misreadings(point).find(isInStateBounds);
}

/** `3 unlisted campgrounds match, including A, B, and C.` Up to three that have a name are given. */
export function describeHidden(
  directory: Directory,
  finder: Finder,
  hidden: readonly Candidate[],
  noun: Noun,
): string[] {
  if (hidden.length === 0) return [];
  const names = readNames(
    directory,
    finder.table,
    hidden.map(({ id }) => id),
  );
  const named = hidden
    .flatMap(({ id }) => names.get(id) ?? [])
    .filter((name) => !name.startsWith(UNNAMED))
    .slice(0, 3);
  // Retired records often repeat a name.
  const list = joinNames([...new Set(named)]);
  const count = plural(
    hidden.length,
    `unlisted ${noun.one} matches`,
    `unlisted ${noun.many} match`,
  );
  const pages = hidden.length === 1 ? 'It has no page' : 'They have no page';
  return [
    `${count}${describeNames(list, hidden.length > named.length)}. ${pages} today; repeat with include_unlisted: true.`,
  ];
}

function describeNames(list: string, isPartial: boolean): string {
  if (list === '') return ', but RIDB gives no name for any';
  return `${isPartial ? ', including ' : ': '}${list}`;
}

/** Explain location-only matches and offer another spelling when none of the matches has the requested name. */
export function describeOtherName(
  filters: PlaceFilters,
  noun: Noun,
  shown: readonly Candidate[],
  search: Omit<NameSearch, 'query'>,
): string[] {
  const { search: query } = filters;
  if (!query) return [];
  const geography: string[] = [];
  for (const { state, text } of query.terms) {
    if (!state) continue;
    const { finder, directory } = search;
    const literal = rowidsOf(directory.handle, finder.search, state.literal);
    if (shown.some((row) => !literal.has(row.rowid))) {
      geography.push(
        `Some results match "${text}" by location (${state.code}) even though their text lacks it.`,
      );
    }
  }
  const respelled = respellName({ ...search, query });
  if (!respelled) return geography;
  const { count, text } = respelled;
  const asked = query.terms.map((term) => term.text).join(' ');
  // Another filter may have left out a record of that very name.
  const record = `${filterNames(filters).length > 1 ? 'matching ' : ''}${noun.one}`;
  return [
    ...geography,
    `No ${record} is named "${asked}"; spelled "${text}", the query matches ${count.toLocaleString('en-US')}.`,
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

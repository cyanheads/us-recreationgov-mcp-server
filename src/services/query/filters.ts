/**
 * @fileoverview The filters every finder shares: resolving what the caller wrote
 * to stored values, turning it into SQL conditions, and reading the records that
 * pass in the finder's order. Page lists and distances live outside SQL, so a
 * finder reads the keys of every match, then the full rows of one page.
 * @module services/query/filters
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import type { SqlValue } from '@cyanheads/mcp-ts-core/mirror';
import { UNNAMED } from '@/services/directory/campsite-loader.js';
import type { Directory } from '@/services/directory/directory-store.js';
import type { ReadHandle } from '@/services/directory/read-only-handle.js';
import type { SearchTable } from '@/services/directory/schema.js';
import { parseState, STATES, type StateCode } from '@/services/directory/state-locator.js';
import type { ActivityRow, AgencyRow, ListedKind, SqlBoolean } from '@/services/directory/types.js';
import { totalBookings } from '@/services/history/booking-history.js';
import { describeOtherIds } from './facility-ids.js';
import { buildSearchQuery, type SearchQuery, shortFormsIn } from './fts-query.js';
import { joinNames, quoteName } from './phrasing.js';
import { relevanceOf } from './relevance.js';

// ── What the caller wrote ───────────────────────────────────────────────

/** A point and how far from it a record may be. */
export interface Near {
  latitude: number;
  longitude: number;
  radius_miles: number;
}

/** The place and topic inputs finders share, blanks already unset. */
export interface PlaceInput {
  activity?: string | undefined;
  agency?: string | undefined;
  area_id?: string | undefined;
  near?: Near | undefined;
  query?: string | undefined;
  state?: string | undefined;
}

/** A filter's value once normalized, as `applied_filters` reports it. */
export type AppliedFilters = Record<
  string,
  boolean | number | string | string[] | Record<string, boolean | number | string>
>;

/** Letters and digits in lower case, to compare what a caller wrote with a stored name. */
export const fold = (text: string) =>
  text
    .toLowerCase()
    .replaceAll('&', ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** An agency's name without what may stand in front: `the USDA Forest Service`. */
const foldAgency = (text: string) =>
  fold(text.replaceAll('.', '')).replace(/^(?:the )?(?:(?:us|usda|united states) (?=\S+ \S))?/, '');

export const AGENCY_ALIASES: ReadonlyMap<string, string> = new Map([
  ['usfs', 'FS'],
  ['usfws', 'FWS'],
  ['ace', 'USACE'],
  ['coe', 'USACE'],
  ['corps of engineers', 'USACE'],
  ['usbr', 'BOR'],
  ['usnps', 'NPS'],
]);

/** Letters and pairs of neighbours. Pairs keep the order, letters forgive two swapped ones. */
const pieces = (text: string) =>
  new Set(Array.from(text).flatMap((letter, i) => [letter, text.slice(i, i + 2)]));

/** How alike two folded strings are, 0 to 1, by the pieces they share. */
function likeness(a: string, b: string): number {
  const [left, right] = [pieces(a), pieces(b)];
  const shared = [...left].filter((piece) => right.has(piece)).length;
  return (2 * shared) / (left.size + right.size);
}

/** Below this, a suggestion is noise. */
const MIN_LIKENESS = 0.55;

/** ` Close matches: A, B, or C.`, or nothing when none is close. */
function suggest(text: string, options: readonly { label: string; spellings: string[] }[]): string {
  const target = fold(text);
  const close = options
    .map(({ label, spellings }) => ({
      label,
      score: Math.max(...spellings.map((spelling) => likeness(target, fold(spelling)))),
    }))
    .filter(({ score }) => score >= MIN_LIKENESS)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  if (close.length === 0) return '';
  const names = joinNames(
    close.map(({ label }) => label),
    'or',
  );
  return ` Close matches: ${names}.`;
}

/** @throws {McpError} `unknown_state`. */
export function resolveState(text: string): StateCode {
  const code = parseState(text);
  if (code) return code;
  const close = suggest(
    text,
    STATES.map((state) => ({ label: `${state.name} (${state.code})`, spellings: [state.name] })),
  );
  throw validationError(`No state or territory is named "${text}".${close}`, {
    reason: 'unknown_state',
  });
}

/** The abbreviation records carry. @throws {McpError} `unknown_agency`. */
export function resolveAgency(handle: ReadHandle, text: string): string {
  const agencies = handle
    .prepare<Pick<AgencyRow, 'abbreviation' | 'name'>>('SELECT abbreviation, name FROM agency')
    .all();
  const target = foldAgency(text);
  const alias = AGENCY_ALIASES.get(target);
  const match =
    agencies.find(({ abbreviation }) => fold(abbreviation) === target) ??
    agencies.find(
      ({ abbreviation, name }) => abbreviation === alias || foldAgency(name) === target,
    );
  if (match) return match.abbreviation;
  const close = suggest(
    text,
    agencies.map(({ abbreviation, name }) => ({
      label: `${quoteName(name)} (${abbreviation})`,
      spellings: [abbreviation, name],
    })),
  );
  throw validationError(`No agency is named "${text}".${close}`, { reason: 'unknown_agency' });
}

/** RIDB files some labels both as one word and as two, under different IDs. */
export const activityKey = (text: string) => fold(text).replaceAll(' ', '');

/** @throws {McpError} `unknown_activity`. */
export function resolveActivity(handle: ReadHandle, text: string): { ids: string[]; name: string } {
  const activities = handle
    .prepare<Pick<ActivityRow, 'id' | 'name'>>('SELECT id, name FROM activity ORDER BY name')
    .all();
  const exact = activities.find(({ id }) => id === text);
  if (exact) return { ids: [exact.id], name: exact.name };
  const target = activityKey(text);
  const matches = activities.filter(({ name }) => activityKey(name) === target);
  const first = matches[0];
  if (first) return { ids: matches.map(({ id }) => id), name: first.name };
  const close = suggest(
    text,
    activities.map(({ id, name }) => ({ label: `${quoteName(name)} (${id})`, spellings: [name] })),
  );
  throw validationError(`No activity is named "${text}".${close}`, { reason: 'unknown_activity' });
}

// ── Conditions ──────────────────────────────────────────────────────────

/** One filter the caller set, as a condition on a finder's rows. */
export interface SqlFilter {
  /** The input's name, which notices print. */
  name: string;
  params: readonly SqlValue[];
  /** True for a row that passes. False and null both fail it. */
  sql: string;
}

/** The caller's place filters, ready to run. */
export interface PlaceFilters {
  applied: AppliedFilters;
  near: Near | undefined;
  /** Things the caller should know about how the filters were read. */
  notices: string[];
  search: SearchQuery | undefined;
  sql: SqlFilter[];
}

const ENTITIES_BY_ACTIVITY_SQL =
  'SELECT entity_id FROM entity_activity WHERE activity_id IN (SELECT value FROM json_each(?))';

/** Conditions on a facility, or on the facility a tour or permit entry belongs to. */
const FACILITY_SQL = {
  state: 'facility.id IN (SELECT facility_id FROM facility_state WHERE state = ?)',
  agency: 'facility.agency = ?',
  area_id: 'facility.id IN (SELECT facility_id FROM facility_area WHERE area_id = ?)',
  activity: `facility.id IN (${ENTITIES_BY_ACTIVITY_SQL})`,
};
const AREA_SQL = {
  state: 'area.id IN (SELECT area_id FROM area_state WHERE state = ?)',
  agency: 'area.agency = ?',
  area_id: 'area.id = ?',
  activity: `area.id IN (${ENTITIES_BY_ACTIVITY_SQL})`,
};

/** Adds one condition with one bound value. */
export function addFilter(
  filters: PlaceFilters,
  name: string,
  applied: AppliedFilters[string],
  sql: string,
  value: SqlValue,
): void {
  filters.applied[name] = applied;
  filters.sql.push({ name, sql, params: [value] });
}

/** Adds the condition that `column` holds one of `values`, bound as one JSON array. */
export function addListFilter(
  filters: PlaceFilters,
  name: string,
  column: string,
  values: readonly string[],
): void {
  const sql = `${column} IN (SELECT value FROM json_each(?))`;
  addFilter(filters, name, [...values], sql, JSON.stringify(values));
}

/**
 * A short form that is a state's code as well: `Las Vegas NM` also finds national
 * monuments, wherever they are, and nothing in the rows says why.
 */
export const describeStateCodes = (search: SearchQuery, source: 'query' | 'suggestion'): string[] =>
  [...shortFormsIn(search)].flatMap(([word, written]) => {
    const state = STATES.find(({ code }) => code === parseState(word));
    if (!state) return [];
    if (source === 'suggestion') {
      return `${state.code} can also mean ${state.name}. Check whether the record refers to the state or to "${written}".`;
    }
    const located = search.terms.some((term) => term.state?.code === state.code);
    const expansion = located ? `The query also finds records in ${state.name}. ` : '';
    return `${expansion}${state.code} in the query is read as "${written}" too. For ${state.name}, leave it out of the query and pass state: ${state.code}.`;
  });

/**
 * Resolves the shared place inputs and turns them into conditions.
 *
 * @throws {McpError} `unknown_state`, `unknown_agency`, or `unknown_activity`.
 */
export function placeFilters(
  directory: Directory,
  input: PlaceInput,
  place: Finder['place'],
): PlaceFilters {
  const { handle } = directory;
  const conditions = place === 'area' ? AREA_SQL : FACILITY_SQL;
  const filters: PlaceFilters = {
    applied: {},
    near: input.near,
    notices: [],
    search: undefined,
    sql: [],
  };
  const add = (name: keyof typeof conditions, value: string, shown = value) =>
    addFilter(filters, name, shown, conditions[name], value);
  if (input.query !== undefined) {
    filters.search = buildSearchQuery(input.query);
    if (filters.search) filters.applied.query = input.query;
    else filters.notices.push('The query holds no letters or digits, so it was left out.');
  }
  if (filters.search && input.state === undefined) {
    filters.notices.push(...describeStateCodes(filters.search, 'query'));
  }
  if (input.near) filters.applied.near = { ...input.near };
  if (input.state !== undefined) add('state', resolveState(input.state));
  if (input.agency !== undefined) add('agency', resolveAgency(handle, input.agency));
  if (input.area_id !== undefined) {
    add('area_id', input.area_id);
    if (!handle.prepare('SELECT 1 FROM area WHERE id = ?').get(input.area_id)) {
      filters.notices.push(
        `No area has the ID ${input.area_id}; area_id values come from recreation_find_areas.`,
        ...describeOtherIds(directory, [input.area_id]),
      );
    }
  }
  if (input.activity !== undefined) {
    const { ids, name } = resolveActivity(handle, input.activity);
    add('activity', JSON.stringify(ids), name);
    if (ids.length > 1) filters.applied.activity_ids = ids;
  }
  return filters;
}

// ── Records that pass ───────────────────────────────────────────────────

/** What a finder searches: its table, its joins, and how its rows are placed and paged. */
export interface Finder {
  /** The finder's table, then the joins its conditions need. */
  from: string;
  /** The page that decides whether a record is hidden as unlisted. Absent: none ever is. */
  page?: { id: string; kind: ListedKind };
  /** The table with the point, and the place conditions. */
  place: 'area' | 'facility';
  /** The records it covers whatever the caller asks, as SQL. */
  scope: string;
  search: SearchTable;
  table: 'area' | 'facility' | 'permit_entry' | 'tour';
}

/** The key of one record that passes, or that misses by one filter. */
export interface Candidate {
  /** Set with `near`, unless the record has no point. */
  distanceMiles?: number;
  /** Bit `n` set when it fails the `n`th of {@link filterNames}; 0 for a match. */
  failed: number;
  id: string;
  /** Reservable, known to have no page, and not asked for. */
  isHidden: boolean;
  /** Set with `near` when the record has no point, so its distance can't be told. */
  isUnplaced: boolean;
  rowid: number;
}

interface CandidateRow {
  failed: number;
  id: string;
  lat: number | null;
  lon: number | null;
  page_id: string;
  reservable: SqlBoolean;
  rowid: number;
}

/** The orders a caller can ask for in place of a finder's own. */
export const RECORD_ORDERS = ['most_booked'] as const;
export type RecordOrder = (typeof RECORD_ORDERS)[number];

export type SortedBy = 'bookings_fy' | 'distance' | 'name' | 'relevance';

export const sortedBy = ({ near, search }: PlaceFilters, order?: RecordOrder): SortedBy => {
  if (order === 'most_booked') return 'bookings_fy';
  if (near) return 'distance';
  return search ? 'relevance' : 'name';
};

const EARTH_RADIUS_MILES = 3958.8;
/** Slightly under the real 69.1, so the latitude band never cuts into the circle. */
const MILES_PER_DEGREE = 69;

/** Great-circle distance. */
export function distanceMiles(from: Near, lat: number, lon: number): number {
  const radians = Math.PI / 180;
  const dLat = Math.sin(((lat - from.latitude) * radians) / 2);
  const dLon = Math.sin(((lon - from.longitude) * radians) / 2);
  const h = dLat * dLat + Math.cos(from.latitude * radians) * Math.cos(lat * radians) * dLon * dLon;
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A finder's condition that a record matches the FTS5 query bound to it. */
const searchSql = ({ search, table }: Finder) =>
  `${table}.rowid IN (SELECT rowid FROM ${search} WHERE ${search} MATCH ?)`;

/** The rows an FTS5 expression matches, for comparison with filtered results. */
export const rowidsOf = (
  handle: ReadHandle,
  search: SearchTable,
  match: string,
): ReadonlySet<number> =>
  new Set(
    handle
      .prepare<{ rowid: number }>(`SELECT rowid FROM ${search} WHERE ${search} MATCH ?`)
      .all(match)
      .map(({ rowid }) => rowid),
  );

/** How many records the finder covers match an FTS5 query, whatever the filters say. */
export function countSearchMatches(handle: ReadHandle, finder: Finder, match: string): number {
  const { from, scope } = finder;
  const sql = `SELECT count(*) AS n FROM ${from} WHERE ${scope} AND ${searchSql(finder)}`;
  return handle.prepare<{ n: number }>(sql).get(match)?.n ?? 0;
}

const candidateColumns = ({ page, place, table }: Finder, failedSql: string) =>
  `${table}.rowid AS rowid, ${table}.id AS id, ${place}.lat AS lat, ${place}.lon AS lon,
   ${page ? `facility.reservable AS reservable, ${page.id} AS page_id` : `0 AS reservable, '' AS page_id`},
   ${failedSql} AS failed`;

/** Whether a record takes reservations but is known to have no page, which hides it by default. */
export const isUnlisted = (
  directory: Directory,
  kind: ListedKind,
  { id, reservable }: { id: string; reservable: SqlBoolean },
): boolean => reservable === 1 && directory.listed(kind, id).state === 'unlisted';

function toCandidate(
  directory: Directory,
  finder: Finder,
  row: CandidateRow,
  near: Near | undefined,
  includeUnlisted: boolean,
): Candidate {
  const { failed, id, lat, lon, rowid } = row;
  const isUnplaced = near !== undefined && (lat === null || lon === null);
  return {
    failed,
    id,
    rowid,
    isUnplaced,
    isHidden:
      !includeUnlisted &&
      finder.page !== undefined &&
      isUnlisted(directory, finder.page.kind, { id: row.page_id, reservable: row.reservable }),
    ...(near && lat !== null && lon !== null && { distanceMiles: distanceMiles(near, lat, lon) }),
  };
}

const byText = (a: string, b: string) => Number(a > b) - Number(a < b);

const byDistance = (a: Candidate, b: Candidate) =>
  (a.distanceMiles ?? Infinity) - (b.distanceMiles ?? Infinity) || byText(a.id, b.id);

/** Highest count first. A record without one goes last, below a count of 0. */
function byBookings(facilities: readonly Candidate[]) {
  const counts = new Map(facilities.map(({ id }) => [id, totalBookings(id) ?? -1]));
  return (a: Candidate, b: Candidate) =>
    (counts.get(b.id) as number) - (counts.get(a.id) as number) || byText(a.id, b.id);
}

/**
 * Reads every record that passes, in the order asked, else the finder's own:
 * distance, else relevance, else name. Ties go by ID, compared as text. Hidden
 * records are included and marked, and with `near` so are the ones without a
 * point, which come last by distance.
 *
 * @param options.isSorted False when only which records pass matters. It saves
 *   a search the ranking, which costs far more than the match.
 */
export function readCandidates(
  directory: Directory,
  finder: Finder,
  filters: PlaceFilters,
  {
    includeUnlisted,
    isSorted = true,
    order,
  }: { includeUnlisted: boolean; isSorted?: boolean; order?: RecordOrder | undefined },
): Candidate[] {
  const { from, place, scope, search, table } = finder;
  const { near } = filters;
  const conditions = [scope, ...filters.sql.map(({ sql }) => sql)];
  const params: SqlValue[] = filters.sql.flatMap(({ params: values }) => values);
  let source = from;
  // Records RIDB left unnamed come last; by their placeholder they would come first.
  let orderBy = `${table}.name = '${UNNAMED}', ${table}.name COLLATE NOCASE, ${table}.id`;
  if (filters.search && !isSorted) {
    conditions.push(searchSql(finder));
    params.push(filters.search.match);
  } else if (filters.search) {
    const relevance = relevanceOf(search, table, filters.search);
    source += relevance.joins;
    params.unshift(...relevance.params);
    orderBy = relevance.orderBy;
  }
  if (near) {
    const degrees = near.radius_miles / MILES_PER_DEGREE;
    conditions.push(`(${place}.lat IS NULL OR ${place}.lat BETWEEN ? AND ?)`);
    params.push(near.latitude - degrees, near.latitude + degrees);
  }
  // SQL knows neither distances nor booking counts, so it leaves those orders to the sort below.
  const isSortedBySql = isSorted && near === undefined && order === undefined;
  const candidates = directory.handle
    .prepare<CandidateRow>(
      `SELECT ${candidateColumns(finder, '0')} FROM ${source}
       WHERE ${conditions.join(' AND ')} ${isSortedBySql ? `ORDER BY ${orderBy}` : ''}`,
    )
    .all(...params)
    .map((row) => toCandidate(directory, finder, row, near, includeUnlisted))
    .filter(
      ({ distanceMiles: miles }) => !near || miles === undefined || miles <= near.radius_miles,
    );
  if (!isSorted) return candidates;
  if (order) return candidates.sort(byBookings(candidates));
  return near ? candidates.sort(byDistance) : candidates;
}

/** The filters a record can fail, in the order of `Candidate.failed`'s bits. */
export const filterNames = ({ near, search, sql }: PlaceFilters): string[] => [
  ...sql.map(({ name }) => name),
  ...(search ? ['query'] : []),
  ...(near ? ['near'] : []),
];

/**
 * Reads, in one pass, every record that fails at most one filter. For a search
 * that matched nothing, these are the records one change would bring back.
 */
export function readNearMisses(
  directory: Directory,
  finder: Finder,
  filters: PlaceFilters,
  { includeUnlisted }: { includeUnlisted: boolean },
): Candidate[] {
  const { from, scope } = finder;
  const { near } = filters;
  const conditions = [...filters.sql];
  if (filters.search) {
    conditions.push({ name: 'query', sql: searchSql(finder), params: [filters.search.match] });
  }
  const failed = conditions.map(({ sql }, bit) => `CASE WHEN ${sql} THEN 0 ELSE ${1 << bit} END`);
  const nearBit = 1 << conditions.length;
  return directory.handle
    .prepare<CandidateRow>(
      `SELECT * FROM (SELECT ${candidateColumns(finder, failed.join(' + ') || '0')}
         FROM ${from} WHERE ${scope})
       WHERE failed & (failed - 1) = 0`,
    )
    .all(...conditions.flatMap(({ params }) => params))
    .map((row) => {
      const candidate = toCandidate(directory, finder, row, near, includeUnlisted);
      const isFar = near && !((candidate.distanceMiles ?? Infinity) <= near.radius_miles);
      return isFar ? { ...candidate, failed: candidate.failed | nearBit } : candidate;
    })
    .filter((candidate) => (candidate.failed & (candidate.failed - 1)) === 0);
}

/** The records shown, those hidden as unlisted, and how many `near` couldn't place. */
export function sortOut<T extends Candidate>(candidates: readonly T[]) {
  const placed = candidates.filter(({ isUnplaced }) => !isUnplaced);
  return {
    shown: placed.filter(({ isHidden }) => !isHidden),
    hidden: placed.filter(({ isHidden }) => isHidden),
    unplaced: candidates.filter(({ isHidden, isUnplaced }) => isUnplaced && !isHidden).length,
  };
}

/** Quoted names by ID, for the few records a notice names. One RIDB left unnamed has its ID instead. */
export function readNames(
  { handle }: Directory,
  table: Finder['table'],
  ids: readonly string[],
): Map<string, string> {
  const rows = handle
    .prepare<{ id: string; name: string }>(
      `SELECT id, name FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(ids));
  return new Map(
    rows.map(({ id, name }) => [id, name === UNNAMED ? `${name} ${id}` : quoteName(name)]),
  );
}

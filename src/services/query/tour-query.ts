/**
 * @fileoverview Finds ticketed tours by length, effort, walking distance, and
 * steps. Many tours leave a trait out, so a trait filter has three outcomes, and
 * the tours it can't judge are counted instead of passing or vanishing.
 * @module services/query/tour-query
 */

import type { Directory } from '@/services/directory/directory-store.js';
import type { ReadHandle } from '@/services/directory/read-only-handle.js';
import type { FacilityKind, StateSource, TourEffort, TourRow } from '@/services/directory/types.js';
import { type FacilityListRow, readFacilityRows } from './facility-fields.js';
import { describeUnknownFacilities, labelFacility } from './facility-query.js';
import {
  addFilter,
  type Candidate,
  type Finder,
  fold,
  type PlaceFilters,
  type PlaceInput,
  placeFilters,
  readCandidates,
  readNames,
  sortOut,
} from './filters.js';
import { type FinderPage, readFinderPage } from './finder-page.js';
import { tourPage } from './page-url.js';
import { joinNames, plural, roundMiles } from './phrasing.js';
import { present } from './present.js';
import { describeUnstated } from './site-filters.js';
import type { Noun } from './zero-hit.js';

const TOURS: Noun = { one: 'tour', many: 'tours' };

const TOUR_FINDER: Finder = {
  table: 'tour',
  place: 'facility',
  from: 'tour JOIN facility ON facility.id = tour.facility_id',
  scope: 'TRUE',
  search: { table: 'tour_fts', weights: '10, 4, 1' },
  page: { kind: 'tour', id: 'tour.id' },
};

export interface TourSearch extends Pick<PlaceInput, 'area_id' | 'near' | 'query' | 'state'> {
  accessible?: boolean | undefined;
  /** Any one is enough. */
  effort: readonly TourEffort[];
  /** Empty for every facility. */
  facilityIds: readonly string[];
  includeUnlisted: boolean;
  limit: number;
  maxDistanceMiles?: number | undefined;
  maxMinutes?: number | undefined;
  maxSteps?: number | undefined;
  offset: number;
  tourType?: string | undefined;
}

export interface TourResult {
  accessibility_text?: string;
  accessible: boolean;
  amenities?: string;
  booking_url?: string;
  description?: string;
  directions?: string;
  distance_from_near_miles?: number;
  /** Walking distance. */
  distance_miles?: number;
  duration_minutes?: number;
  effort?: TourEffort;
  effort_text?: string;
  facility_id: string;
  facility_name: string;
  hours_text?: string;
  important_information?: string;
  listed?: boolean;
  name: string;
  state_source?: StateSource;
  states: string[];
  steps?: number;
  tour_id: string;
  type: string;
}

export interface TourPage extends FinderPage {
  /**
   * For each trait filter, the tours that pass everything they record but don't
   * record this trait. A tour missing two counts under both.
   */
  leftOutUnrecorded: Record<string, number>;
  tours: TourResult[];
}

/**
 * Runs one search and reads its page.
 *
 * @throws {McpError} `unknown_state`.
 */
export function findTours(directory: Directory, search: TourSearch): TourPage {
  const { handle } = directory;
  const { facilityIds, includeUnlisted, limit, maxSteps, offset } = search;
  const { area_id, near, query, state } = search;
  const filters = placeFilters(handle, { area_id, near, query, state }, 'facility');
  if (facilityIds.length > 0) {
    addFilter(
      filters,
      'facility_ids',
      [...facilityIds],
      'tour.facility_id IN (SELECT value FROM json_each(?))',
      JSON.stringify(facilityIds),
    );
  }
  addTourType(handle, filters, search.tourType);
  if (search.accessible !== undefined) {
    const { accessible } = search;
    addFilter(filters, 'accessible', accessible, 'tour.accessible = ?', accessible ? 1 : 0);
  }
  const traits = addTraits(filters, search);

  // Read what no trait rules out, then set the tours a trait can't judge apart.
  const open = readCandidates(directory, TOUR_FINDER, relax(filters, traits), { includeUnlisted });
  const unrecorded = readUnrecorded(handle, filters, traits);
  const isJudged = ({ rowid }: Candidate) => !unrecorded.get(rowid);
  const leftOut = traits.map(
    (_, bit) =>
      sortOut(open).shown.filter(({ rowid }) => ((unrecorded.get(rowid) ?? 0) >> bit) & 1).length,
  );

  const asked = describeFacilities(directory, facilityIds);
  const page = readFinderPage(directory, {
    candidates: open.filter(isJudged),
    filters,
    finder: TOUR_FINDER,
    includeUnlisted,
    isExplained: asked.isFruitless,
    limit,
    noun: TOURS,
    offset,
    pinned: 'facility_ids',
  });
  return {
    ...page,
    leftOutUnrecorded: Object.fromEntries(traits.map((name, bit) => [name, leftOut[bit] ?? 0])),
    tours: readTours(directory, page.records),
    notices: [
      ...asked.notices,
      ...page.notices,
      ...(maxSteps === undefined ? [] : describeStepless(directory, page.shown)),
      ...describeUnstated(traits, leftOut, TOURS),
    ],
  };
}

// ── Filters ─────────────────────────────────────────────────────────────

/** `cave` and `cave tour` both name `Cave Tour`. A type no tour has matches nothing. */
function addTourType(handle: ReadHandle, filters: PlaceFilters, text: string | undefined): void {
  if (text === undefined) return;
  const types = handle
    .prepare<{ type: string }>('SELECT DISTINCT type FROM tour ORDER BY type')
    .all()
    .map(({ type }) => type);
  const target = fold(text);
  const match =
    types.find((type) => fold(type) === target) ??
    types.find((type) => fold(type) === `${target} tour`);
  if (!match) {
    filters.notices.push(`No tour has the type "${text}"; the types are ${joinNames(types)}.`);
  }
  addFilter(filters, 'tour_type', match ?? text, 'tour.type = ?', match ?? text);
}

/**
 * Adds the filters on traits a tour may not record. Each condition is null, not
 * false, where the trait is missing.
 *
 * @returns Their names, which are the last ones in `filters.sql`.
 */
function addTraits(filters: PlaceFilters, search: TourSearch): string[] {
  const { effort, maxDistanceMiles, maxMinutes, maxSteps } = search;
  const start = filters.sql.length;
  if (effort.length > 0) {
    addFilter(
      filters,
      'effort',
      [...effort],
      'tour.effort IN (SELECT value FROM json_each(?))',
      JSON.stringify(effort),
    );
  }
  if (maxMinutes !== undefined) {
    addFilter(filters, 'max_minutes', maxMinutes, 'tour.duration_minutes <= ?', maxMinutes);
  }
  if (maxDistanceMiles !== undefined) {
    addFilter(
      filters,
      'max_distance_miles',
      maxDistanceMiles,
      'tour.distance_miles <= ?',
      maxDistanceMiles,
    );
  }
  if (maxSteps !== undefined) {
    // An accessible tour rarely states a step count, and it is the best answer for someone who can't climb.
    addFilter(
      filters,
      'max_steps',
      maxSteps,
      'CASE WHEN tour.steps IS NULL AND tour.accessible = 1 THEN 1 ELSE tour.steps <= ? END',
      maxSteps,
    );
  }
  return filters.sql.slice(start).map(({ name }) => name);
}

/** The same filters, letting through what a trait can't judge. */
const relax = (filters: PlaceFilters, traits: readonly string[]): PlaceFilters => ({
  ...filters,
  sql: filters.sql.map((filter) =>
    traits.includes(filter.name) ? { ...filter, sql: `(${filter.sql}) IS NOT 0` } : filter,
  ),
});

/** By `tour.rowid`: bit `n` set when the tour doesn't record the `n`th trait asked about. */
function readUnrecorded(
  handle: ReadHandle,
  filters: PlaceFilters,
  traits: readonly string[],
): ReadonlyMap<number, number> {
  if (traits.length === 0) return new Map();
  const conditions = filters.sql.filter(({ name }) => traits.includes(name));
  const missing = conditions.map(
    ({ sql }, bit) => `CASE WHEN (${sql}) IS NULL THEN ${1 << bit} ELSE 0 END`,
  );
  const rows = handle
    .prepare<{ missing: number; rowid: number }>(
      `SELECT rowid, ${missing.join(' + ')} AS missing FROM tour`,
    )
    .all(...conditions.flatMap(({ params }) => params));
  return new Map(rows.map((row) => [row.rowid, row.missing]));
}

// ── Rows ────────────────────────────────────────────────────────────────

type TourListRow = TourRow & {
  facility_name: string;
  kind: FacilityKind;
  state_source: StateSource | null;
  states: string;
};

function readTours(directory: Directory, records: readonly Candidate[]): TourResult[] {
  const rows = directory.handle
    .prepare<TourListRow>(
      `SELECT tour.*, facility.name AS facility_name, facility.kind, facility.states, facility.state_source
       FROM tour JOIN facility ON facility.id = tour.facility_id
       WHERE tour.id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(records.map(({ id }) => id)));
  const rowById = new Map(rows.map((row) => [row.id, row]));
  return records.flatMap(({ distanceMiles, id }) => {
    const row = rowById.get(id);
    if (!row) return [];
    const page = tourPage(directory, row.id, { id: row.facility_id, kind: row.kind });
    return [
      present({
        tour_id: row.id,
        facility_id: row.facility_id,
        facility_name: row.facility_name,
        name: row.name,
        type: row.type,
        states: JSON.parse(row.states) as string[],
        state_source: row.state_source,
        duration_minutes: row.duration_minutes,
        effort: row.effort,
        effort_text: row.effort_text,
        distance_miles: row.distance_miles,
        steps: row.steps,
        accessible: row.accessible === 1,
        hours_text: row.hours_text,
        accessibility_text: row.accessibility_text,
        description: row.description,
        important_information: row.important_information,
        amenities: row.amenities,
        directions: row.directions,
        listed: page.listed,
        booking_url: page.url,
        distance_from_near_miles: distanceMiles === undefined ? null : roundMiles(distanceMiles),
      }),
    ];
  });
}

// ── Notices ─────────────────────────────────────────────────────────────

/** Facilities asked for that don't exist or have no tours. `isFruitless` when that is all of them. */
function describeFacilities(
  directory: Directory,
  ids: readonly string[],
): { isFruitless: boolean; notices: string[] } {
  const rows = readFacilityRows<FacilityListRow & { tour_count: number }>(directory, ids, [
    'tour_count',
  ]);
  const unknown = ids.filter((id) => !rows.has(id));
  const bare = [...rows.values()].filter((row) => row.tour_count === 0);
  return {
    isFruitless: ids.length > 0 && unknown.length + bare.length === ids.length,
    notices: [
      ...describeUnknownFacilities(unknown),
      ...(bare.length > 0
        ? [
            `RIDB publishes no tours for ${joinNames(bare.map(({ id, name }) => labelFacility({ facility_id: id, name })))}.`,
          ]
        : []),
    ],
  };
}

/** Matches that pass `max_steps` without a step count. Up to three are named. */
function describeStepless(directory: Directory, shown: readonly Candidate[]): string[] {
  const stepless = new Set(
    directory.handle
      .prepare<{ rowid: number }>('SELECT rowid FROM tour WHERE steps IS NULL')
      .all()
      .map(({ rowid }) => rowid),
  );
  const ids = shown.filter(({ rowid }) => stepless.has(rowid)).map(({ id }) => id);
  if (ids.length === 0) return [];
  const names = readNames(directory, 'tour', ids.slice(0, 3));
  const named = joinNames(ids.slice(0, 3).map((id) => names.get(id) ?? id));
  if (ids.length === 1) {
    return [
      `${named} records no step count; it is included because RIDB marks it accessible. Read what it says about access before recommending it.`,
    ];
  }
  const subject =
    ids.length > 3 ? `${plural(ids.length, 'match', 'matches')}, including ${named},` : named;
  return [
    `${subject} record no step count; they are included because RIDB marks them accessible. Read what they say about access before recommending them.`,
  ];
}

/**
 * @fileoverview Finds ticketed tours by duration, effort, tour distance, and
 * steps. Many tours leave a trait out, so a trait filter has three outcomes, and
 * the tours it can't judge are counted instead of passing or vanishing.
 * @module services/query/tour-query
 */

import type { Directory } from '@/services/directory/directory-store.js';
import type { ReadHandle } from '@/services/directory/read-only-handle.js';
import type { FacilityKind, StateSource, TourEffort, TourRow } from '@/services/directory/types.js';
import { type FacilityListRow, readFacilityRows } from './facility-fields.js';
import { describeSelectedIds, describeUnknownFacilities, labelFacility } from './facility-ids.js';
import {
  addFilter,
  addListFilter,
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
import { joinNames, plural, quoteName, roundMiles } from './phrasing.js';
import { present, sectionPicker } from './present.js';
import { describeUnstated } from './site-filters.js';
import { findTourPages, type TourWithoutDetails } from './tour-pages.js';
import type { Noun } from './zero-hit.js';

const TOURS: Noun = { one: 'tour', many: 'tours' };

const TOUR_FINDER: Finder = {
  table: 'tour',
  place: 'facility',
  from: 'tour JOIN facility ON facility.id = tour.facility_id',
  scope: 'TRUE',
  search: 'tour_fts',
  page: { kind: 'tour', id: 'tour.id' },
};

/** `basics` is every field but the six texts, and is always returned. */
export const TOUR_SECTIONS = [
  'basics',
  'description',
  'important_information',
  'accessibility',
  'amenities',
  'directions',
  'hours',
] as const;
export type TourSection = (typeof TOUR_SECTIONS)[number];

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
  /** Empty for all of them. */
  sections: readonly TourSection[];
  tourIds: readonly string[];
  tourType?: string | undefined;
  unreadFacilityIds: readonly string[];
}

/** A tour. A text whose section wasn't asked for is absent. */
export interface TourResult {
  accessibility_text?: string;
  accessible: boolean;
  amenities?: string;
  booking_url?: string;
  description?: string;
  directions?: string;
  distance_from_near_miles?: number;
  /** Tour distance, including any recorded travel by boat or vehicle. */
  distance_miles?: number;
  duration_minutes?: number;
  effort?: TourEffort;
  effort_text?: string;
  facility_id: string;
  facility_name: string;
  hours_text?: string;
  important_information?: string;
  /** Of the facility, as RIDB gives a tour no point of its own. */
  latitude?: number;
  listed?: boolean;
  longitude?: number;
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
  toursWithoutDetails: TourWithoutDetails[];
}

/**
 * Runs one search and reads its page.
 *
 * @throws {McpError} `unknown_state`.
 */
export function findTours(directory: Directory, search: TourSearch): TourPage {
  const { handle } = directory;
  const { facilityIds, includeUnlisted, limit, maxSteps, offset, sections } = search;
  const { area_id, near, query, state } = search;
  const filters = placeFilters(directory, { area_id, near, query, state }, 'facility');
  const pages = findTourPages(directory, filters, facilityIds, search.tourIds);
  const hasPages = pages.notices.length > 0;
  if (search.tourIds.length > 0) {
    addListFilter(filters, 'tour_ids', 'tour.id', search.tourIds);
  }
  if (facilityIds.length > 0) {
    addListFilter(filters, 'facility_ids', 'tour.facility_id', facilityIds);
  }
  addTourType(handle, filters, search.tourType, hasPages);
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

  const asked = describeFacilities(directory, facilityIds, pages.parents);
  const page = readFinderPage(directory, {
    candidates: open.filter(isJudged),
    filters,
    finder: TOUR_FINDER,
    includeUnlisted,
    // Without a recorded ID to look for, widening the radius cannot recover a missing point.
    isExplained: asked.isFruitless || (pages.onlyPageIds && pages.accounted.size > 0),
    limit,
    noun: hasPages ? { one: 'recorded tour', many: 'recorded tours' } : TOURS,
    offset,
    pinned: ['facility_ids', 'tour_ids'],
  });
  return {
    ...page,
    leftOutUnrecorded: Object.fromEntries(traits.map((name, bit) => [name, leftOut[bit] ?? 0])),
    tours: readTours(directory, page.records, sections),
    toursWithoutDetails: pages.rows,
    notices: [
      ...asked.notices,
      ...describeSelectedIds(
        directory,
        'tour',
        search.tourIds.filter((id) => !pages.accounted.has(id)),
        search.unreadFacilityIds,
        open,
        isJudged,
      ),
      ...pages.notices,
      ...page.notices,
      ...(maxSteps === undefined ? [] : describeStepless(directory, page.shown, sections)),
      ...describeUnstated(traits, leftOut, TOURS),
    ],
  };
}

// ── Filters ─────────────────────────────────────────────────────────────

/** `cave` and `cave tour` both name `Cave Tour`. A type no tour has matches nothing. */
function addTourType(
  handle: ReadHandle,
  filters: PlaceFilters,
  text: string | undefined,
  hasPages: boolean,
): void {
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
    filters.notices.push(
      `No ${hasPages ? 'recorded tour' : 'tour'} has the type "${text}"; the types are ${joinNames(types.map(quoteName))}.`,
    );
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
  if (effort.length > 0) addListFilter(filters, 'effort', 'tour.effort', effort);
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
  lat: number | null;
  lon: number | null;
  state_source: StateSource | null;
  states: string;
};

function readTours(
  directory: Directory,
  records: readonly Candidate[],
  sections: readonly TourSection[],
): TourResult[] {
  const wants = sectionPicker(sections);
  const rows = directory.handle
    .prepare<TourListRow>(
      `SELECT tour.*, facility.name AS facility_name, facility.kind, facility.states, facility.state_source,
              facility.lat, facility.lon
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
        latitude: row.lat,
        longitude: row.lon,
        duration_minutes: row.duration_minutes,
        effort: row.effort,
        effort_text: row.effort_text,
        distance_miles: row.distance_miles,
        steps: row.steps,
        accessible: row.accessible === 1,
        hours_text: wants('hours') ? row.hours_text : null,
        accessibility_text: wants('accessibility') ? row.accessibility_text : null,
        description: wants('description') ? row.description : null,
        important_information: wants('important_information') ? row.important_information : null,
        amenities: wants('amenities') ? row.amenities : null,
        directions: wants('directions') ? row.directions : null,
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
  pageParents: ReadonlySet<string>,
): { isFruitless: boolean; notices: string[] } {
  const rows = readFacilityRows<FacilityListRow & { tour_count: number }>(directory, ids, [
    'tour_count',
  ]);
  const unknown = ids.filter((id) => !rows.has(id) && !pageParents.has(id));
  const bare = [...rows.values()].filter((row) => row.tour_count === 0 && !pageParents.has(row.id));
  return {
    isFruitless: ids.length > 0 && ![...rows.values()].some((row) => row.tour_count > 0),
    notices: [
      ...describeUnknownFacilities(directory, unknown),
      ...(bare.length > 0
        ? [
            `RIDB publishes no tours for ${joinNames(bare.map(({ id, name }) => labelFacility({ facility_id: id, name })))}.`,
          ]
        : []),
    ],
  };
}

/** The texts that speak of stairs and wheelchairs. Most tours have no notes in the first. */
const ACCESS_SECTIONS = ['accessibility', 'description', 'important_information'] as const;

/** Matches that pass `max_steps` without a step count. Up to three are named. */
function describeStepless(
  directory: Directory,
  shown: readonly Candidate[],
  sections: readonly TourSection[],
): string[] {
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
  const read = ACCESS_SECTIONS.every(sectionPicker(sections))
    ? 'Read'
    : `Repeat with sections ${joinNames(ACCESS_SECTIONS)} to read`;
  if (ids.length === 1) {
    return [
      `${named} records no step count; it is included because RIDB marks it accessible. ${read} what it says about access before recommending it.`,
    ];
  }
  const subject =
    ids.length > 3 ? `${plural(ids.length, 'match', 'matches')}, including ${named},` : named;
  return [
    `${subject} record no step count; they are included because RIDB marks them accessible. ${read} what they say about access before recommending them.`,
  ];
}

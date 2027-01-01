/**
 * @fileoverview Finds the forests, parks, districts, refuges, and lake projects
 * facilities belong to, and counts what each contains.
 * @module services/query/area-query
 */

import type { Directory } from '@/services/directory/directory-store.js';
import type { AreaRow, FacilityKind, SqlBoolean, StateSource } from '@/services/directory/types.js';
import {
  contactFields,
  type EntityActivity,
  type EntityAddress,
  type EntityLink,
  readActivities,
  readAddresses,
  readLinks,
} from './entity-details.js';
import { describeOtherIds } from './facility-ids.js';
import {
  addListFilter,
  type Candidate,
  type Finder,
  isUnlisted,
  type PlaceInput,
  placeFilters,
} from './filters.js';
import { type FinderPage, readFinderPage } from './finder-page.js';
import { areaPage } from './page-url.js';
import { joinNames, roundMiles } from './phrasing.js';
import { present } from './present.js';
import type { Noun } from './zero-hit.js';

const AREAS: Noun = { one: 'area', many: 'areas' };

const AREA_FINDER: Finder = {
  table: 'area',
  place: 'area',
  from: 'area',
  scope: 'TRUE',
  search: 'area_fts',
};

export const AREA_SECTIONS = ['description', 'contact', 'activities', 'links'] as const;
export type AreaSection = (typeof AREA_SECTIONS)[number];

export interface AreaSearch extends Omit<PlaceInput, 'area_id'> {
  /** Empty for every area. */
  areaIds: readonly string[];
  include: readonly AreaSection[];
  limit: number;
  offset: number;
}

/** An area. The fields of a section that wasn't asked for are absent. */
export interface AreaResult {
  activities?: EntityActivity[];
  addresses?: EntityAddress[];
  agency?: string;
  area_id: string;
  description?: string;
  directions?: string;
  distance_miles?: number;
  email?: string;
  email_withheld?: boolean;
  facility_counts: Partial<Record<FacilityKind, number>>;
  fees?: string;
  last_updated?: string;
  latitude?: number;
  links?: EntityLink[];
  listed?: boolean;
  longitude?: number;
  name: string;
  page_url?: string;
  phone?: string;
  state_source?: StateSource;
  states: string[];
  stay_limit?: string;
}

export interface AreaPage extends Omit<FinderPage, 'hiddenUnlisted'> {
  areas: AreaResult[];
  /** IDs asked for that no area has. */
  notFound: string[];
}

/**
 * Runs one search and reads its page.
 *
 * @throws {McpError} `unknown_state`, `unknown_agency`, or `unknown_activity`.
 */
export function findAreas(directory: Directory, search: AreaSearch): AreaPage {
  const { activity, agency, areaIds, include, limit, near, offset, query, state } = search;
  const { handle } = directory;
  const filters = placeFilters(directory, { activity, agency, near, query, state }, 'area');
  if (areaIds.length > 0) addListFilter(filters, 'area_ids', 'area.id', areaIds);
  const known = new Set(
    handle
      .prepare<{ id: string }>('SELECT id FROM area WHERE id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(areaIds))
      .map(({ id }) => id),
  );
  const notFound = areaIds.filter((id) => !known.has(id));
  const { hiddenUnlisted: _, ...page } = readFinderPage(directory, {
    filters,
    finder: AREA_FINDER,
    includeUnlisted: false,
    isExplained: areaIds.length > 0 && known.size === 0,
    limit,
    noun: AREAS,
    offset,
    pinned: ['area_ids'],
  });
  return {
    ...page,
    areas: readAreas(directory, page.records, include),
    notFound,
    notices: [
      ...(notFound.length > 0
        ? [
            `No area has the ID ${joinNames(notFound, 'or')}; search with query to find its ID.`,
            ...describeOtherIds(directory, notFound),
          ]
        : []),
      ...page.notices,
      ...(near
        ? [
            "Distances are to each area's centre point; a large forest or park can begin far closer.",
          ]
        : []),
    ],
  };
}

function readAreas(
  directory: Directory,
  records: readonly Candidate[],
  include: readonly AreaSection[],
): AreaResult[] {
  const ids = records.map(({ id }) => id);
  const rows = directory.handle
    .prepare<AreaRow>('SELECT * FROM area WHERE id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(ids));
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const counts = countFacilities(directory, ids);
  const addresses = include.includes('contact') && readAddresses(directory, ids);
  const activities = include.includes('activities') && readActivities(directory, ids);
  const links = include.includes('links') && readLinks(directory, ids);
  return records.flatMap(({ distanceMiles, id }): AreaResult[] => {
    const row = rowById.get(id);
    if (!row) return [];
    const page = areaPage(directory, id);
    const { description, directions, fees, last_updated, stay_limit } = row;
    return [
      {
        ...present({
          area_id: id,
          name: row.name,
          agency: row.agency,
          states: JSON.parse(row.states) as string[],
          state_source: row.state_source,
          latitude: row.lat,
          longitude: row.lon,
          distance_miles: distanceMiles === undefined ? null : roundMiles(distanceMiles),
          facility_counts: counts.get(id) ?? {},
          listed: page.listed,
          page_url: page.url,
        }),
        ...(include.includes('description') &&
          present({ stay_limit, description, directions, fees, last_updated })),
        ...(addresses && { ...contactFields(row), addresses: addresses.get(id) ?? [] }),
        ...(activities && { activities: activities.get(id) ?? [] }),
        ...(links && { links: links.get(id) ?? [] }),
      },
    ];
  });
}

/**
 * What each area contains, most common kind first. Unlisted records are left
 * out, so a count equals the total the facility finder gives for the area.
 */
function countFacilities(
  directory: Directory,
  areaIds: readonly string[],
): Map<string, AreaResult['facility_counts']> {
  const rows = directory.handle
    .prepare<{ area_id: string; id: string; kind: FacilityKind; reservable: SqlBoolean }>(
      `SELECT facility_area.area_id, facility.id, facility.kind, facility.reservable
       FROM facility_area JOIN facility ON facility.id = facility_area.facility_id
       WHERE facility_area.area_id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(areaIds));
  const counts = new Map<string, Map<FacilityKind, number>>();
  for (const row of rows) {
    if (isUnlisted(directory, 'facility', row)) continue;
    const kinds = counts.get(row.area_id) ?? new Map<FacilityKind, number>();
    counts.set(row.area_id, kinds);
    kinds.set(row.kind, (kinds.get(row.kind) ?? 0) + 1);
  }
  return new Map(
    [...counts].map(([id, kinds]) => [
      id,
      Object.fromEntries([...kinds].sort(([, a], [, b]) => b - a)),
    ]),
  );
}

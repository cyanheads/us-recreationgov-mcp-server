/**
 * @fileoverview Finds facilities of every kind by name, place, and topic, and
 * reads full facility records by ID.
 * @module services/query/facility-query
 */

import type { Directory } from '@/services/directory/directory-store.js';
import type { FacilityKind, FacilityRow, SiteType } from '@/services/directory/types.js';
import { type LoopCount, mergeLoops } from './campsite-query.js';
import {
  contactFields,
  type EntityActivity,
  type EntityAddress,
  type EntityLink,
  readActivities,
  readAddresses,
  readLinks,
} from './entity-details.js';
import {
  type FacilityFields,
  type FacilityListRow,
  facilityFields,
  readFacilityRows,
} from './facility-fields.js';
import { describeUnknownFacilities, labelFacility } from './facility-ids.js';
import {
  addListFilter,
  type Finder,
  type PlaceInput,
  placeFilters,
  type RecordOrder,
} from './filters.js';
import { type FinderPage, readFinderPage } from './finder-page.js';
import { joinNames } from './phrasing.js';
import { present, sectionPicker } from './present.js';
import type { Noun } from './zero-hit.js';

const RECORDS: Noun = { one: 'record', many: 'records' };

const FACILITY_FINDER: Finder = {
  table: 'facility',
  place: 'facility',
  from: 'facility',
  scope: 'TRUE',
  search: 'facility_fts',
  page: { kind: 'facility', id: 'facility.id' },
};

/** A facility row of any kind. */
export interface TypedFacilityFields extends FacilityFields {
  entry_count: number;
  kind: FacilityKind;
  raw_type: string;
  tour_count: number;
}

const TYPED_COLUMNS = ['entry_count', 'tour_count'] as const;
type TypedFacilityRow = FacilityListRow & Pick<FacilityRow, (typeof TYPED_COLUMNS)[number]>;

const typedFacilityFields = (
  directory: Directory,
  row: TypedFacilityRow,
  distanceMiles?: number,
): TypedFacilityFields => ({
  ...facilityFields(directory, row, distanceMiles),
  kind: row.kind,
  raw_type: row.raw_type,
  entry_count: row.entry_count,
  tour_count: row.tour_count,
});

// ── Finding ─────────────────────────────────────────────────────────────

export interface FacilitySearch extends PlaceInput {
  includeUnlisted: boolean;
  /** Any one is enough; none means every kind. */
  kinds: readonly FacilityKind[];
  limit: number;
  offset: number;
  /** Absent for the finder's own order. */
  order?: RecordOrder | undefined;
}

/**
 * Runs one search and reads its page.
 *
 * @throws {McpError} `unknown_state`, `unknown_agency`, or `unknown_activity`.
 */
export function findFacilities(
  directory: Directory,
  search: FacilitySearch,
): FinderPage & { facilities: TypedFacilityFields[] } {
  const { includeUnlisted, kinds, limit, offset, order } = search;
  const filters = placeFilters(directory, search, 'facility');
  if (kinds.length > 0) addListFilter(filters, 'kinds', 'facility.kind', kinds);
  const page = readFinderPage(directory, {
    filters,
    finder: FACILITY_FINDER,
    includeUnlisted,
    limit,
    noun: RECORDS,
    offset,
    order,
  });
  const rows = readFacilityRows<TypedFacilityRow>(
    directory,
    page.records.map(({ id }) => id),
    TYPED_COLUMNS,
  );
  return {
    ...page,
    facilities: page.records.flatMap(({ distanceMiles, id }) => {
      const row = rows.get(id);
      return row ? [typedFacilityFields(directory, row, distanceMiles)] : [];
    }),
  };
}

// ── Reading by ID ───────────────────────────────────────────────────────

export const FACILITY_SECTIONS = [
  'description',
  'directions',
  'fees',
  'accessibility',
  'contact',
  'activities',
  'links',
  'sites',
] as const;
export type FacilitySection = (typeof FACILITY_SECTIONS)[number];

/** A facility's public sites, counted. */
export interface SiteSummary {
  by_type: Partial<Record<SiteType, number>>;
  /** One entry per loop, as `mergeLoops` orders and names them. Sites that name no loop are in no entry. */
  loops: LoopCount[];
  site_count: number;
}

/** A full record. A section that wasn't asked for is absent. */
export interface FacilityRecord extends TypedFacilityFields {
  accessibility?: string;
  activities?: EntityActivity[];
  addresses?: EntityAddress[];
  description?: string;
  directions?: string;
  email?: string;
  email_withheld?: boolean;
  fees?: string;
  last_updated?: string;
  links?: EntityLink[];
  phone?: string;
  site_summary?: SiteSummary;
  stay_limit?: string;
}

const RECORD_COLUMNS = [
  ...TYPED_COLUMNS,
  'accessibility',
  'description',
  'directions',
  'email',
  'email_withheld',
  'fees',
  'last_updated',
  'phone',
  'stay_limit',
] as const;
type FacilityRecordRow = FacilityListRow & Pick<FacilityRow, (typeof RECORD_COLUMNS)[number]>;

/** Reads records in the order asked. No sections means all of them. */
export function getFacilities(
  directory: Directory,
  {
    facilityIds,
    sections,
  }: { facilityIds: readonly string[]; sections: readonly FacilitySection[] },
): { facilities: FacilityRecord[]; notFound: string[]; notices: string[] } {
  const wants = sectionPicker(sections);
  const rows = readFacilityRows<FacilityRecordRow>(directory, facilityIds, RECORD_COLUMNS);
  const addresses = wants('contact') && readAddresses(directory, facilityIds);
  const activities = wants('activities') && readActivities(directory, facilityIds);
  const links = wants('links') && readLinks(directory, facilityIds);
  const sites = wants('sites') && readSiteSummaries(directory, facilityIds);

  const facilities = facilityIds.flatMap((id): FacilityRecord[] => {
    const row = rows.get(id);
    if (!row) return [];
    return [
      {
        ...typedFacilityFields(directory, row),
        ...present({
          stay_limit: row.stay_limit,
          last_updated: row.last_updated,
          description: wants('description') ? row.description : null,
          directions: wants('directions') ? row.directions : null,
          fees: wants('fees') ? row.fees : null,
          accessibility: wants('accessibility') ? row.accessibility : null,
        }),
        ...(addresses && { ...contactFields(row), addresses: addresses.get(id) ?? [] }),
        ...(activities && { activities: activities.get(id) ?? [] }),
        ...(links && { links: links.get(id) ?? [] }),
        ...(sites && { site_summary: sites.get(id) ?? { site_count: 0, by_type: {}, loops: [] } }),
      },
    ];
  });
  const notFound = facilityIds.filter((id) => !rows.has(id));
  const vehicles = facilities.filter((row) => row.raw_type === 'Vehicle Permit');
  return {
    facilities,
    notFound,
    notices: [
      ...describeUnknownFacilities(directory, notFound),
      ...(vehicles.length
        ? [
            `The reservation archive supplies ${joinNames(vehicles.map(labelFacility))}. RIDB has no facility description, fees or rules for these permits.`,
          ]
        : []),
      ...describeBarePermits(facilities),
    ],
  };
}

function readSiteSummaries(
  { handle }: Directory,
  facilityIds: readonly string[],
): Map<string, SiteSummary> {
  const rows = handle
    .prepare<{ facility_id: string; loop: string | null; n: number; site_type: SiteType }>(
      `SELECT facility_id, site_type, loop, count(*) AS n FROM campsite
       WHERE facility_id IN (SELECT value FROM json_each(?)) GROUP BY facility_id, site_type, loop`,
    )
    .all(JSON.stringify(facilityIds));
  const summaries = new Map<string, SiteSummary>();
  for (const { facility_id: id, loop, n, site_type: type } of rows) {
    const summary = summaries.get(id) ?? { site_count: 0, by_type: {}, loops: [] };
    summaries.set(id, summary);
    summary.site_count += n;
    summary.by_type[type] = (summary.by_type[type] ?? 0) + n;
    if (loop === null) continue;
    const entry = summary.loops.find(({ name }) => name === loop);
    if (entry) entry.count += n;
    else summary.loops.push({ name: loop, count: n });
  }
  for (const summary of summaries.values()) {
    summary.loops = mergeLoops(summary.loops);
  }
  return summaries;
}

// ── Notices ─────────────────────────────────────────────────────────────

/** If such a permit has entry points at all, only its own page names them. */
function describeBarePermits(facilities: readonly FacilityRecord[]): string[] {
  const bare = facilities.filter(
    ({ booking_url, entry_count, kind, raw_type }) =>
      kind === 'permit' &&
      raw_type !== 'Vehicle Permit' &&
      entry_count === 0 &&
      booking_url !== undefined,
  );
  if (bare.length === 0) return [];
  return [
    `RIDB publishes no entry points for ${joinNames(bare.map(labelFacility))}; look for them at ${bare.length === 1 ? 'its booking_url' : 'their booking_url pages'}.`,
  ];
}

/**
 * @fileoverview Lists the entry points, zones, and launch segments RIDB
 * publishes under permits. Most permits publish none, so the result says how
 * many each permit asked about has.
 * @module services/query/permit-entry-query
 */

import type { Directory } from '@/services/directory/directory-store.js';
import type { FacilityKind, PermitEntryRow, SqlBoolean } from '@/services/directory/types.js';
import { getHistory } from '@/services/history/booking-history.js';
import { type FacilityListRow, readFacilityRows } from './facility-fields.js';
import { describeSelectedIds, describeUnknownFacilities, labelFacility } from './facility-ids.js';
import { addListFilter, type Finder, type PlaceInput, placeFilters } from './filters.js';
import { type FinderPage, readFinderPage } from './finder-page.js';
import { facilityPage } from './page-url.js';
import { joinNames } from './phrasing.js';
import { present, sectionPicker } from './present.js';
import type { Noun } from './zero-hit.js';

const ENTRIES: Noun = { one: 'entry', many: 'entries' };

/** An entry has no page of its own, so its permit's decides whether it is hidden. */
const ENTRY_FINDER: Finder = {
  table: 'permit_entry',
  place: 'facility',
  from: 'permit_entry JOIN facility ON facility.id = permit_entry.facility_id',
  scope: 'TRUE',
  search: 'entry_fts',
  page: { kind: 'facility', id: 'facility.id' },
};

/** `basics` is every field but the four texts, and is always returned. */
export const PERMIT_ENTRY_SECTIONS = [
  'basics',
  'description',
  'important_information',
  'directions',
  'parking',
] as const;
export type PermitEntrySection = (typeof PERMIT_ENTRY_SECTIONS)[number];

export interface PermitEntrySearch extends Pick<PlaceInput, 'query' | 'state'> {
  entryIds: readonly string[];
  /** Empty for every permit. */
  facilityIds: readonly string[];
  includeUnlisted: boolean;
  limit: number;
  offset: number;
  /** Empty for all of them. */
  sections: readonly PermitEntrySection[];
  unreadFacilityIds: readonly string[];
}

/** An entry. A text whose section wasn't asked for is absent. */
export interface PermitEntryResult {
  booking_url?: string;
  /** Markdown, as are `directions`, `important_information`, and `parking`. */
  description?: string;
  directions?: string;
  district?: string;
  entry_id: string;
  facility_id: string;
  facility_name: string;
  important_information?: string;
  latitude?: number;
  longitude?: number;
  name: string;
  parking?: string;
  town?: string;
  type: string;
  zone?: string;
}

/** One facility asked about, in the order asked. */
export interface PermitFacility {
  booking_url?: string;
  /** Entries RIDB publishes for it, whatever the other filters say. */
  entries_published: number;
  facility_id: string;
  found: boolean;
  name?: string;
}

/**
 * Runs one search and reads its page.
 *
 * @throws {McpError} `unknown_state`.
 */
export function findPermitEntries(
  directory: Directory,
  search: PermitEntrySearch,
): FinderPage & { entries: PermitEntryResult[]; facilities: PermitFacility[] } {
  const { facilityIds, includeUnlisted, limit, offset, query, state } = search;
  const filters = placeFilters(directory, { query, state }, 'facility');
  if (search.entryIds.length > 0) {
    addListFilter(filters, 'entry_ids', 'permit_entry.id', search.entryIds);
  }
  if (facilityIds.length > 0) {
    addListFilter(filters, 'facility_ids', 'permit_entry.facility_id', facilityIds);
  }
  const facilities = readPermitFacilities(directory, facilityIds);
  const page = readFinderPage(directory, {
    filters,
    finder: ENTRY_FINDER,
    includeUnlisted,
    isExplained: facilityIds.length > 0 && facilities.every((one) => one.entries_published === 0),
    limit,
    noun: ENTRIES,
    offset,
    pinned: ['facility_ids', 'entry_ids'],
  });
  return {
    ...page,
    entries: readEntries(
      directory,
      page.records.map(({ id }) => id),
      search.sections,
    ),
    facilities,
    notices: [
      ...describeUnknownFacilities(
        directory,
        facilities.filter(({ found }) => !found).map(({ facility_id: id }) => id),
      ),
      ...describeEmptyPermits(directory, facilities),
      ...describeSelectedIds(
        directory,
        'permit_entry',
        search.entryIds,
        search.unreadFacilityIds,
        page.candidates,
      ),
      ...page.notices,
    ],
  };
}

function readPermitFacilities(directory: Directory, ids: readonly string[]): PermitFacility[] {
  const rows = readFacilityRows<FacilityListRow & { entry_count: number }>(directory, ids, [
    'entry_count',
  ]);
  return ids.map((id) => {
    const row = rows.get(id);
    if (!row) return { facility_id: id, found: false, entries_published: 0 };
    const { url } = facilityPage(directory, row);
    return present({
      facility_id: id,
      found: true,
      name: row.name,
      entries_published: row.entry_count,
      booking_url: url,
    });
  });
}

type EntryRow = PermitEntryRow & {
  raw_type: string;
  facility_name: string;
  kind: FacilityKind;
  reservable: SqlBoolean;
};

function readEntries(
  directory: Directory,
  ids: readonly string[],
  sections: readonly PermitEntrySection[],
): PermitEntryResult[] {
  const wants = sectionPicker(sections);
  const rows = directory.handle
    .prepare<EntryRow>(
      `SELECT permit_entry.*, facility.name AS facility_name, facility.kind, facility.raw_type, facility.reservable
       FROM permit_entry JOIN facility ON facility.id = permit_entry.facility_id
       WHERE permit_entry.id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(ids));
  const rowById = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = rowById.get(id);
    if (!row) return [];
    const { url } = facilityPage(directory, { ...row, id: row.facility_id });
    return [
      present({
        entry_id: row.id,
        facility_id: row.facility_id,
        facility_name: row.facility_name,
        name: row.name,
        type: row.type,
        zone: row.zone,
        district: row.district,
        town: row.town,
        description: wants('description') ? row.description : null,
        important_information: wants('important_information') ? row.important_information : null,
        directions: wants('directions') ? row.directions : null,
        parking: wants('parking') ? row.parking : null,
        latitude: row.lat,
        longitude: row.lon,
        booking_url: url,
      }),
    ];
  });
}

/** Permits without entries, and where to look instead. */
function describeEmptyPermits(
  { handle }: Directory,
  facilities: readonly PermitFacility[],
): string[] {
  const empty = facilities.flatMap(({ booking_url, entries_published, facility_id, name }) =>
    name !== undefined && entries_published === 0 ? [{ booking_url, facility_id, name }] : [],
  );
  if (empty.length === 0) return [];
  const hasPage = empty.some(({ booking_url: url }) => url !== undefined);
  const hasHistory = empty.some(({ facility_id: id }) => getHistory(id) !== undefined);
  const next = [
    ...(hasPage ? ['use the booking_url in per_facility'] : []),
    ...(hasHistory ? [`${hasPage ? '' : 'use '}recreation_get_booking_history for demand`] : []),
  ];
  // Some day-use permits are filed as ticket desks, with their trailheads as tours.
  const desks = new Set(
    handle
      .prepare<{ id: string }>(
        'SELECT DISTINCT facility_id AS id FROM tour WHERE facility_id IN (SELECT value FROM json_each(?))',
      )
      .all(JSON.stringify(empty.map(({ facility_id: id }) => id)))
      .map(({ id }) => id),
  );
  const ticketed = empty.filter(({ facility_id: id }) => desks.has(id));
  return [
    `RIDB publishes no entries for ${joinNames(empty.map(labelFacility))}${next.length > 0 ? `; ${next.join(', and ')}` : ''}.`,
    ...(ticketed.length > 0
      ? [`recreation_find_tours lists the tickets of ${joinNames(ticketed.map(labelFacility))}.`]
      : []),
  ];
}

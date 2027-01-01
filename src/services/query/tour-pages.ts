/**
 * @fileoverview Tour pages that have no RIDB row. A page identifies its parent
 * and nothing about the tour's traits, so it cannot enter the ranked result.
 * @module services/query/tour-pages
 */
import type { Directory } from '@/services/directory/directory-store.js';
import { tourParent } from '@/services/directory/listed-index.js';
import { SITE_URL } from '@/services/directory/types.js';
import { addListFilter, type Finder, type PlaceFilters, readCandidates } from './filters.js';
import { within } from './fts-query.js';
import { joinNames, plural } from './phrasing.js';

const PARENTS: Finder = {
  table: 'facility',
  place: 'facility',
  from: 'facility',
  scope: 'TRUE',
  search: 'facility_fts',
};

export interface TourWithoutDetails {
  booking_url: string;
  facility_id: string;
  facility_name?: string;
  tour_id: string;
}

/** Match only the parent's identity and geography, never another tour's description or name. */
function matchingParents(directory: Directory, place: PlaceFilters, ids: string[]) {
  const filters: PlaceFilters = {
    ...place,
    applied: {},
    sql: [...place.sql],
    search: place.search && {
      ...place.search,
      match: within(['name', 'area_name', 'kind', 'state'], place.search.match),
    },
  };
  addListFilter(filters, 'facility_ids', 'facility.id', ids);
  const matches = readCandidates(directory, PARENTS, filters, {
    includeUnlisted: true,
    isSorted: false,
  });
  return new Map(matches.map((row) => [row.id, row]));
}

/**
 * Called before tour-only conditions are added to the place filters. Keep page
 * evidence independent of recorded totals, listing exclusions and pagination.
 */
export function findTourPages(
  directory: Directory,
  place: PlaceFilters,
  facilityIds: readonly string[],
  tourIds: readonly string[],
) {
  const parents = new Set<string>();
  const rows: TourWithoutDetails[] = [];
  const notices: string[] = [];
  const accounted = new Set<string>();
  const result = { parents, rows, notices, accounted, onlyPageIds: false };
  if (!directory.tourPaths.size) return result;

  const candidates: TourWithoutDetails[] = [];
  const selected = new Set(tourIds);
  const facilities = new Set(facilityIds);
  const byId = directory.handle.prepare<{ id: string }>(
    'SELECT id FROM tour WHERE id IN (SELECT value FROM json_each(?))',
  );
  const recorded = new Set(
    byId.all(JSON.stringify([...directory.tourPaths.keys()])).map((row) => row.id),
  );
  result.onlyPageIds =
    tourIds.length > 0 && tourIds.every((id) => directory.tourPaths.has(id) && !recorded.has(id));
  for (const [tour_id, path] of directory.tourPaths) {
    if (recorded.has(tour_id)) continue;
    const facility_id = tourParent(path);
    if (facilities.size && !facilities.has(facility_id)) continue;
    parents.add(facility_id);
    if (selected.size && !selected.has(tour_id)) continue;
    candidates.push({ tour_id, facility_id, booking_url: `${SITE_URL}${path}` });
  }
  if (!candidates.length) return result;
  const hasPlace = place.search || place.near || place.sql.length;
  if (!hasPlace && !selected.size && !facilities.size) {
    notices.push(
      `The page lists contain ${plural(candidates.length, 'tour page', 'tour pages')} without RIDB details. Search by place, facility_ids or tour_ids to list them separately. Tour filters cannot check their traits.`,
    );
    return result;
  }

  const ids = [...new Set(candidates.map((row) => row.facility_id))];
  const allowed = hasPlace ? matchingParents(directory, place, ids) : undefined;
  const names = new Map(
    directory.handle
      .prepare<{ id: string; name: string }>(
        'SELECT id,name FROM facility WHERE id IN (SELECT value FROM json_each(?))',
      )
      .all(JSON.stringify(ids))
      .map((row) => [row.id, row.name]),
  );
  const counts = new Map<string, number>();
  const unplaced: string[] = [];
  for (const row of candidates) {
    const match = allowed?.get(row.facility_id);
    if (allowed && !match && names.has(row.facility_id)) continue;
    accounted.add(row.tour_id);
    if (allowed && (!match || match.isUnplaced)) {
      unplaced.push(row.tour_id);
      continue;
    }
    const name = names.get(row.facility_id);
    if (name) row.facility_name = name;
    rows.push(row);
    counts.set(row.facility_id, (counts.get(row.facility_id) ?? 0) + 1);
  }
  if (unplaced.length) {
    const reason = place.near
      ? 'without a location for near'
      : 'without a facility record to check the place filters';
    notices.push(
      selected.size || facilities.size
        ? `Tour IDs ${reason}: ${joinNames(unplaced)}.`
        : `${plural(unplaced.length, 'tour page', 'tour pages')} ${reason} left out.`,
    );
  }
  if (rows.length) {
    const byFacility = joinNames([...counts].map(([id, n]) => `${n} at facility ${id}`));
    notices.push(
      `Tour pages without RIDB details: ${byFacility}. Names, lengths, steps and other traits are unknown. These pages are outside the recorded total and pagination. Tour filters cannot check their traits.`,
    );
  }
  return result;
}

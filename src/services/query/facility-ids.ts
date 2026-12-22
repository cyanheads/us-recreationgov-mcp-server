/**
 * @fileoverview How notices name a facility, and what they say about a facility
 * ID the directory doesn't have: whether another tool answers for it, or what
 * else the ID names.
 * @module services/query/facility-ids
 */

import type { Directory } from '@/services/directory/directory-store.js';
import { getHistory } from '@/services/history/booking-history.js';
import { joinNames, quoteName } from './phrasing.js';

/** `"Half Dome Permits" (234652)`. */
export const labelFacility = ({ facility_id: id, name }: { facility_id: string; name: string }) =>
  `${quoteName(name)} (${id})`;

interface NamedElsewhere {
  /** The record's facility. Null for an area, which has many. */
  facility_id: string | null;
  id: string;
  input: 'area_id' | 'campsite_id' | 'entry_id' | 'tour_id';
}

const NAMED_ELSEWHERE_SQL = `
  WITH asked AS (SELECT value AS id FROM json_each(?))
  SELECT id, 'tour_id' AS input, facility_id FROM tour WHERE id IN asked
  UNION ALL SELECT id, 'entry_id', facility_id FROM permit_entry WHERE id IN asked
  UNION ALL SELECT id, 'campsite_id', facility_id FROM campsite WHERE id IN asked
  UNION ALL SELECT id, 'area_id', NULL FROM area WHERE id IN asked`;

/** `106 is a tour_id (facility 234640) and an area_id.` Short IDs are used for several kinds of record. */
function describeOtherIds(handle: Directory['handle'], ids: readonly string[]): string[] {
  const kinds = new Map<string, string[]>();
  for (const { facility_id: facilityId, id, input } of handle
    .prepare<NamedElsewhere>(NAMED_ELSEWHERE_SQL)
    .all(JSON.stringify(ids))) {
    const article = /^[ae]/.test(input) ? 'an' : 'a';
    const facility = facilityId === null ? '' : ` (facility ${facilityId})`;
    kinds.set(id, [...(kinds.get(id) ?? []), `${article} ${input}${facility}`]);
  }
  return ids.flatMap((id) => {
    const names = kinds.get(id);
    return names ? [`${id} is ${joinNames(names)}.`] : [];
  });
}

/**
 * Sentences on the facility IDs a call named that the directory lacks.
 *
 * @param finder The tool whose results carry the IDs the caller should pass.
 */
export function describeUnknownFacilities(
  { handle }: Directory,
  ids: readonly string[],
  finder:
    | 'recreation_find_campgrounds'
    | 'recreation_find_facilities' = 'recreation_find_facilities',
): string[] {
  const isBooked = (id: string) => getHistory(id) !== undefined;
  const booked = ids.filter(isBooked);
  const unknown = ids.filter((id) => !isBooked(id));
  const sentences: string[] = [];
  if (booked.length > 0) {
    sentences.push(
      `RIDB's export has no record of ${joinNames(booked, 'or')}; recreation_get_booking_history still answers for ${booked.length === 1 ? 'it' : 'them'}.`,
    );
  }
  if (unknown.length > 0) {
    sentences.push(
      `No facility has the ID ${joinNames(unknown, 'or')}; ${finder} returns the IDs to pass.`,
      ...describeOtherIds(handle, unknown),
    );
  }
  return sentences;
}

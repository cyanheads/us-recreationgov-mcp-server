/**
 * @fileoverview How notices name a facility, and what they say about a facility
 * or campsite ID the directory doesn't have: whether another tool answers for
 * it, or what else the ID names.
 * @module services/query/facility-ids
 */

import type { Directory } from '@/services/directory/directory-store.js';
import { getHistory } from '@/services/history/booking-history.js';
import { joinNames, quoteName } from './phrasing.js';

/** `"Half Dome Permits" (234652)`. */
export const labelFacility = ({ facility_id: id, name }: { facility_id: string; name: string }) =>
  `${quoteName(name)} (${id})`;

interface NamedElsewhere {
  /** The record's facility. Null for an area, which has many, and for a facility itself. */
  facility_id: string | null;
  id: string;
  input: 'area_id' | 'campsite_id' | 'entry_id' | 'facility_id' | 'tour_id';
}

const NAMED_ELSEWHERE_SQL = `
  WITH asked AS (SELECT value AS id FROM json_each(?))
  SELECT id, 'tour_id' AS input, facility_id FROM tour WHERE id IN asked
  UNION ALL SELECT id, 'entry_id', facility_id FROM permit_entry WHERE id IN asked
  UNION ALL SELECT id, 'campsite_id', facility_id FROM campsite WHERE id IN asked
  UNION ALL SELECT id, 'facility_id', NULL FROM facility WHERE id IN asked
  UNION ALL SELECT id, 'area_id', NULL FROM area WHERE id IN asked`;

const isBooked = (id: string) => getHistory(id) !== undefined;

/**
 * `106 is a tour_id (facility 234640) and an area_id.` Short IDs are used for
 * several kinds of record. For a campsite or a facility, also the input that takes it.
 */
function describeOtherIds({ handle }: Directory, ids: readonly string[]): string[] {
  const stored = handle.prepare<NamedElsewhere>(NAMED_ELSEWHERE_SQL).all(JSON.stringify(ids));
  const facilities = new Set(
    stored.flatMap(({ id, input }) => (input === 'facility_id' ? id : [])),
  );
  // A few vehicle permits have bookings and a page, and no record in the export.
  const unrecorded = ids.filter((id) => isBooked(id) && !facilities.has(id));
  const found: NamedElsewhere[] = [
    ...stored,
    ...unrecorded.map((id) => ({ facility_id: null, id, input: 'facility_id' as const })),
  ];
  const kinds = new Map<string, string[]>();
  for (const { facility_id: facilityId, id, input } of found) {
    const article = /^[ae]/.test(input) ? 'an' : 'a';
    const facility = facilityId === null ? '' : ` (facility ${facilityId})`;
    kinds.set(id, [...(kinds.get(id) ?? []), `${article} ${input}${facility}`]);
  }
  const has = (kind: NamedElsewhere['input']) => found.some(({ input }) => input === kind);
  return [
    ...ids.flatMap((id) => {
      const names = kinds.get(id);
      return names ? [`${id} is ${joinNames(names)}.`] : [];
    }),
    ...(has('campsite_id')
      ? ['Pass a campsite_id in campsite_ids of recreation_find_campsites.']
      : []),
    ...(has('facility_id') ? ['Pass a facility_id in facility_ids.'] : []),
  ];
}

/**
 * Sentences on the facility IDs a call named that the directory lacks.
 *
 * @param finder The tool whose results carry the IDs the caller should pass.
 */
export function describeUnknownFacilities(
  directory: Directory,
  ids: readonly string[],
  finder:
    | 'recreation_find_campgrounds'
    | 'recreation_find_facilities' = 'recreation_find_facilities',
): string[] {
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
      ...describeOtherIds(directory, unknown),
    );
  }
  return sentences;
}

/**
 * Sentences on the campsite IDs a call named that the directory lacks. Sites
 * held for management are left out when it is built, so "public" keeps the first
 * one true of them.
 */
export const describeUnknownCampsites = (directory: Directory, ids: readonly string[]): string[] =>
  ids.length === 0
    ? []
    : [
        `The directory has no public campsite with the ID ${joinNames(ids, 'or')}.`,
        ...describeOtherIds(directory, ids),
      ];

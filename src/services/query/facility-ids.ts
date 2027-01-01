/**
 * @fileoverview How notices name facilities and explain IDs missing from a result.
 * @module services/query/facility-ids
 */

import type { Directory } from '@/services/directory/directory-store.js';
import { tourParent } from '@/services/directory/listed-index.js';
import { getHistory } from '@/services/history/booking-history.js';
import type { Candidate } from './filters.js';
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
 * several kinds of record. Point callers to the corresponding inputs.
 */
export function describeOtherIds(
  { handle, tourPaths }: Directory,
  ids: readonly string[],
): string[] {
  const stored = handle.prepare<NamedElsewhere>(NAMED_ELSEWHERE_SQL).all(JSON.stringify(ids));
  const recorded = new Set(stored.filter((row) => row.input === 'tour_id').map((row) => row.id));
  for (const id of ids) {
    const path = tourPaths.get(id);
    if (path && !recorded.has(id))
      stored.push({ id, input: 'tour_id', facility_id: tourParent(path) });
  }
  const facilities = new Set(
    stored.flatMap(({ id, input }) => (input === 'facility_id' ? id : [])),
  );
  // A facility in the fiscal-year archive may be absent from the current directory.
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
    ...(has('entry_id')
      ? ['Pass an entry_id in entry_ids of recreation_find_permit_entries.']
      : []),
    ...(has('tour_id') ? ['Pass a tour_id in tour_ids of recreation_find_tours.'] : []),
  ];
}

/** Account for named records against all candidates, including matches on other pages. */
export function describeSelectedIds(
  directory: Directory,
  table: 'permit_entry' | 'tour',
  ids: readonly string[],
  unreadFacilityIds: readonly string[],
  candidates: readonly Candidate[],
  isJudged?: (candidate: Candidate) => boolean,
): string[] {
  if (ids.length === 0) return [];
  const noun = table === 'tour' ? 'tour' : 'entry';
  const absent = new Set(ids);
  const hidden: string[] = [];
  const unplaced: string[] = [];
  const missing: string[] = [];
  for (const row of candidates) {
    absent.delete(row.id);
    if (row.isUnplaced) unplaced.push(row.id);
    else if (isJudged && !isJudged(row)) missing.push(row.id);
    else if (row.isHidden) hidden.push(row.id);
  }
  const notices: string[] = [];
  if (hidden.length) notices.push(`Hidden ${noun} IDs: ${joinNames(hidden)}.`);
  if (unplaced.length) {
    notices.push(`Tour IDs without a location for near: ${joinNames(unplaced)}.`);
  }
  if (missing.length) notices.push(`Tour IDs missing a requested trait: ${joinNames(missing)}.`);
  if (absent.size === 0) return notices;

  const rows = directory.handle
    .prepare<{ id: string; facility_id: string }>(
      `SELECT id, facility_id FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify([...absent]));
  const facilityById = new Map(rows.map(({ id, facility_id }) => [id, facility_id]));
  const unread = new Set(unreadFacilityIds);
  const unknown: string[] = [];
  const waiting: string[] = [];
  const filtered: string[] = [];
  for (const id of absent) {
    const path = table === 'tour' && directory.tourPaths.get(id);
    const facility = facilityById.get(id) ?? (path ? tourParent(path) : undefined);
    if (facility === undefined) unknown.push(id);
    else if (unread.has(facility)) waiting.push(`${id} (facility ${facility})`);
    else filtered.push(id);
  }
  if (unknown.length) {
    notices.push(
      `The directory has no ${noun} with the ID ${joinNames(unknown, 'or')}.`,
      ...describeOtherIds(directory, unknown),
    );
  }
  if (waiting.length) {
    notices.push(`Retry these ${noun} IDs with their unread facilities: ${joinNames(waiting)}.`);
  }
  if (filtered.length) notices.push(`Filtered out ${noun} IDs: ${joinNames(filtered)}.`);
  return notices;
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

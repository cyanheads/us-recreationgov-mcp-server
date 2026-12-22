/**
 * @fileoverview The fields every facility row carries in a result, whichever
 * tool lists it.
 * @module services/query/facility-fields
 */

import type { Directory } from '@/services/directory/directory-store.js';
import type { CoordinatesSource, FacilityRow, StateSource } from '@/services/directory/types.js';
import { totalBookings } from '@/services/history/booking-history.js';
import { facilityPage } from './page-url.js';
import { roundMiles } from './phrasing.js';
import { present } from './present.js';

/** The columns {@link facilityFields} reads, for a query over `facility LEFT JOIN area`. */
const FACILITY_COLUMNS = `facility.id, facility.name, facility.kind, facility.agency,
  facility.area_id, area.name AS area_name, facility.states, facility.state_source, facility.lat,
  facility.lon, facility.coord_source, facility.reservable`;

export type FacilityListRow = Pick<
  FacilityRow,
  | 'agency'
  | 'area_id'
  | 'coord_source'
  | 'id'
  | 'kind'
  | 'lat'
  | 'lon'
  | 'name'
  | 'reservable'
  | 'state_source'
  | 'states'
> & { area_name: string | null };

export interface FacilityFields {
  agency?: string;
  area?: { area_id: string; name: string };
  booking_url?: string;
  /** Bookings in the packaged fiscal year. */
  bookings_fy?: number;
  coordinates_source?: CoordinatesSource;
  distance_miles?: number;
  facility_id: string;
  latitude?: number;
  listed?: boolean;
  longitude?: number;
  name: string;
  reservable: boolean;
  state_source?: StateSource;
  states: string[];
}

export function facilityFields(
  directory: Directory,
  row: FacilityListRow,
  distanceMiles?: number,
): FacilityFields {
  const reservable = row.reservable === 1;
  const page = facilityPage(directory, { id: row.id, kind: row.kind, reservable });
  return present({
    facility_id: row.id,
    name: row.name,
    agency: row.agency,
    area:
      row.area_id !== null && row.area_name !== null
        ? { area_id: row.area_id, name: row.area_name }
        : null,
    states: JSON.parse(row.states) as string[],
    state_source: row.state_source,
    latitude: row.lat,
    longitude: row.lon,
    coordinates_source: row.coord_source,
    distance_miles: distanceMiles === undefined ? null : roundMiles(distanceMiles),
    reservable,
    listed: page.listed,
    booking_url: page.url,
    bookings_fy: totalBookings(row.id),
  });
}

/** Rows for one page of results, by ID. */
export function readFacilityRows<TRow extends FacilityListRow = FacilityListRow>(
  { handle }: Directory,
  ids: readonly string[],
  extraColumns: readonly (keyof TRow & string)[] = [],
): Map<string, TRow> {
  const columns = [FACILITY_COLUMNS, ...extraColumns.map((column) => `facility.${column}`)];
  const rows = handle
    .prepare<TRow>(
      `SELECT ${columns.join(', ')} FROM facility LEFT JOIN area ON area.id = facility.area_id
       WHERE facility.id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(ids));
  return new Map(rows.map((row) => [row.id, row]));
}

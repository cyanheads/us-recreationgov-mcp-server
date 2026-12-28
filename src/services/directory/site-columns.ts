/**
 * @fileoverview The site columns the filters and the fit rule scan, packed into
 * one blob per column when a generation is built. Reading them back is a memory
 * copy, where reading 122,000 rows takes hundreds of milliseconds. Values are in
 * the byte order of every platform the server runs on, little-endian.
 * @module services/directory/site-columns
 */

import type { SqliteHandle, SqlValue } from '@cyanheads/mcp-ts-core/mirror';
import type { ReadHandle } from './read-only-handle.js';
import {
  type CampsiteRow,
  drivewayEntryBits,
  EQUIPMENT,
  type EquipmentColumn,
  SITE_TYPES,
  type SiteColumns,
  type SiteType,
  type SqlBoolean,
  siteTypeBits,
  type WaterProximity,
  waterProximityBits,
} from './types.js';

type ScalarName = Exclude<keyof SiteColumns, 'equipment' | 'length'>;
type ColumnArray = SiteColumns[ScalarName];

/** What a site's row supplies: its own columns and its facility's `rowid`. */
type SourceRow = CampsiteRow & { facility_rowid: number };

interface ColumnSpec {
  array: new (source: ArrayBuffer | number) => ColumnArray;
  value: (row: SourceRow) => number;
}

const orNaN = (value: number | null) => value ?? Number.NaN;
/** Yes, no, and not stated as 1, 0, and -1. */
const triState = (value: SqlBoolean | null) => value ?? -1;

const LIST_KINDS = { none: 0, coarse: 1, detailed: 2 } as const;
const ACCESSIBLE_BASES = { attribute: 1, flag_only: 2 } as const;

/** Every column but the equipment limits, with its array type and how a row fills it. */
const SCALARS: Record<ScalarName, ColumnSpec> = {
  accessOk: { array: Uint8Array, value: (row) => row.access_ok },
  accessibleBasis: {
    array: Uint8Array,
    value: (row) => (row.accessible_basis ? ACCESSIBLE_BASES[row.accessible_basis] : 0),
  },
  alsoTypes: {
    array: Uint32Array,
    value: (row) => siteTypeBits(JSON.parse(row.also_types) as SiteType[]),
  },
  drivewayEntry: {
    array: Uint8Array,
    value: (row) => drivewayEntryBits(row.entry ? [row.entry] : []),
  },
  drivewayFt: { array: Float64Array, value: (row) => orNaN(row.d_ft) },
  electric: { array: Uint8Array, value: (row) => row.electric },
  facilityRowid: { array: Int32Array, value: (row) => row.facility_rowid },
  listKind: { array: Uint8Array, value: (row) => LIST_KINDS[row.list_kind] },
  maxAmps: { array: Uint8Array, value: (row) => row.max_amps ?? 0 },
  maxPeople: { array: Int32Array, value: (row) => row.max_people ?? 0 },
  maxVehicleFt: { array: Float64Array, value: (row) => orNaN(row.v_ft) },
  maxVehicles: { array: Int32Array, value: (row) => row.max_vehicles ?? -1 },
  pets: { array: Int8Array, value: (row) => triState(row.pets) },
  requiredMinPeople: { array: Int32Array, value: (row) => row.required_min_people ?? 0 },
  rowid: { array: Int32Array, value: (row) => row.rowid },
  sewer: { array: Int8Array, value: (row) => triState(row.sewer) },
  siteFt: { array: Float64Array, value: (row) => orNaN(row.s_ft) },
  siteType: { array: Uint8Array, value: (row) => SITE_TYPES.indexOf(row.site_type) },
  tentPadLengthFt: { array: Float64Array, value: (row) => orNaN(row.tent_pad_length_ft) },
  tentPadWidthFt: { array: Float64Array, value: (row) => orNaN(row.tent_pad_width_ft) },
  usage: { array: Uint8Array, value: (row) => (row.usage === 'day' ? 1 : 0) },
  water: { array: Int8Array, value: (row) => triState(row.water) },
  waterProximity: {
    array: Uint8Array,
    value: (row) => waterProximityBits(JSON.parse(row.water_proximity) as WaterProximity[]),
  },
};
const SCALAR_NAMES = Object.keys(SCALARS) as ScalarName[];

/** Every packed column with the name its blob is stored under. */
const COLUMNS: readonly (ColumnSpec & { name: string })[] = [
  ...SCALAR_NAMES.map((name) => ({ name, ...SCALARS[name] })),
  ...EQUIPMENT.map(({ column }) => ({
    name: column,
    array: Float64Array,
    value: (row: SourceRow) => orNaN(row[column]),
  })),
];

const ROWS_PER_READ = 4_000;
const SOURCE_SQL = `
  SELECT campsite.rowid, facility.rowid AS facility_rowid, campsite.site_type, campsite.also_types,
    campsite.usage, campsite.electric, campsite.max_amps, campsite.water, campsite.sewer,
    campsite.max_people, campsite.max_vehicles, campsite.v_ft, campsite.d_ft, campsite.s_ft,
    campsite.required_min_people, campsite.tent_pad_length_ft, campsite.tent_pad_width_ft,
    campsite.entry, campsite.water_proximity, campsite.accessible_basis, campsite.pets,
    campsite.access_ok, campsite.list_kind,
    ${EQUIPMENT.map(({ column }) => `campsite.${column}`).join(', ')}
  FROM campsite JOIN facility ON facility.id = campsite.facility_id
  WHERE campsite.rowid > ? ORDER BY campsite.rowid LIMIT ?`;

/** Packs the columns of a loaded generation into `site_column`. */
export function writeSiteColumns(db: SqliteHandle): void {
  const length = db.prepare<{ n: number }>('SELECT count(*) AS n FROM campsite').get()?.n ?? 0;
  const columns = COLUMNS.map(({ array: TypedArray, name, value }) => ({
    name,
    value,
    data: new TypedArray(length),
  }));
  const select = db.prepare<SourceRow>(SOURCE_SQL);
  let index = 0;
  let last = 0;
  for (;;) {
    const rows = select.all(last, ROWS_PER_READ);
    if (rows.length === 0) break;
    for (const row of rows) {
      for (const { data, value } of columns) data[index] = value(row);
      index++;
      last = row.rowid;
    }
  }
  const insert = db.prepare('INSERT INTO site_column (name, data) VALUES (?, ?)');
  for (const { data, name } of columns) {
    // The handle binds bytes as a blob on both drivers; its types leave them out.
    insert.run(name, data as unknown as SqlValue);
  }
}

/**
 * Reads the columns into memory, about 21 MB for the full directory.
 *
 * @throws When the file lacks a column or holds one packed another way. Every
 *   filter would go on answering from it, wrongly.
 */
export function readSiteColumns(handle: ReadHandle): SiteColumns {
  const select = handle.prepare<{ data: Uint8Array }>(
    'SELECT data FROM site_column WHERE name = ?',
  );
  const columns = Object.fromEntries(
    COLUMNS.map(({ array: TypedArray, name }) => {
      const data = select.get(name)?.data;
      if (!data) throw new Error(`The directory holds no ${name} column.`);
      // The copy also aligns the bytes, which a driver's buffer needn't be.
      return [name, new TypedArray(new Uint8Array(data).buffer)];
    }),
  );
  const length = columns.rowid?.length ?? 0;
  for (const [name, data] of Object.entries(columns)) {
    if (data.length !== length) {
      throw new Error(`The ${name} column holds ${data.length} values for ${length} sites.`);
    }
  }
  const pick = (names: readonly string[]) =>
    Object.fromEntries(names.map((name) => [name, columns[name]]));
  return {
    ...(pick(SCALAR_NAMES) as Pick<SiteColumns, ScalarName>),
    equipment: pick(EQUIPMENT.map(({ column }) => column)) as Record<EquipmentColumn, Float64Array>,
    length,
  };
}

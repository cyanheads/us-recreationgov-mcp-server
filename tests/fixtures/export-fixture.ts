/**
 * @fileoverview The fixture export: 22 facilities, 17 areas, and 208 campsites
 * cut from the RIDB daily export of 2026-12-21, as text, as an archive, and as a
 * finished directory. `ridb-export/` holds the rows as published, with every
 * phone number, email address, and photo credit replaced.
 *
 * | Need | Use |
 * |:--|:--|
 * | The members, some of them edited | {@link fixtureMembers} |
 * | A made-up export with a given number of rows | {@link smallMembers} |
 * | The archive, for `FakeExportHost` | {@link fixtureZip} |
 * | An open database, to query what the loader wrote | {@link loadFixture} |
 * | A mirror directory a reader can open | {@link buildFixtureDirectory} |
 *
 * | Facility | Why it is here |
 * |:--|:--|
 * | 10207636 Look Rock, all sites | Every equipment row, lone vehicle maximums |
 * | 258617 Wilderness Road, its electric sites | Fifth wheel row, address in another state |
 * | 232147 Pinegrove, all sites | Coarse equipment lists, held-back sites |
 * | 233552 Michigan Valley, 250001 Court Sheriff, 232447 Upper Pines | One site per type |
 * | 10158475 Elizabeth Furnace | Accessible by flag only |
 * | 10004589 Earl Cook | Day-use shelters only |
 * | 10060971 Needles group sites, 10314707 Long Meadow | 0,0 with located sites |
 * | 22e27bba… Lock 8 Park | Latitude and longitude swapped, parent area missing |
 * | AP22173 Calf Creek | Longitude without its minus sign |
 * | 256494 Upper Upper Loop | Swapped and wrong, so nothing repairs it |
 * | 210635 Suresnes | Outside every state |
 * | 239049 McCoy Creek, 238992 Big Creek | Three Default addresses, with a point and without |
 * | 10086910 Rocky Mountain timed entry | State only from its area |
 * | 233273 and 445863 Enchantment, 233260 (OLD) Mt. Whitney, 233396 Boundary Waters | Permits with and without entries |
 * | 234640 Mammoth Cave | 20 tours |
 *
 * Rows that point at nothing are in it too: a permit entry, an area link, and
 * the attributes and equipment of campsite 100244.
 * @module tests/fixtures/export-fixture
 */

import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openSqliteHandle, type SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import {
  type CurrentGeneration,
  versionDir,
  writeCurrent,
} from '@/services/directory/current-files.js';
import {
  type ExportTable,
  memberName,
  type TableReader,
} from '@/services/directory/export-tables.js';
import { type LoadResult, loadDirectory, writeMeta } from '@/services/directory/loader.js';
import { SCHEMA_VERSION } from '@/services/directory/schema.js';
import { loadStateLocator } from '@/services/directory/state-locator.js';
import type { BuildPhase } from '@/services/directory/types.js';
import type { VehiclePermit } from '@/services/history/booking-history.js';
import { EXPORT_DATE, EXPORT_ETAG } from './export-host.js';
import { tempDir } from './temp-dir.js';
import { zipArchive } from './zip-archive.js';

/** The export's 21 tables in archive order. No build reads Media, Events, or MemberTours. */
const TABLES = [
  'CampsiteAttributes',
  'Media',
  'Facilities',
  'Campsites',
  'PermitEntrances',
  'Links',
  'Activities',
  'OrgEntities',
  'RecAreas',
  'FacilityAddresses',
  'Tours',
  'Events',
  'Organizations',
  'PermitEntranceZones',
  'MemberTours',
  'PermitEntranceAttributes',
  'TourAttributes',
  'RecAreaAddresses',
  'RecAreaFacilities',
  'EntityActivities',
  'PermittedEquipment',
] as const;
export type FixtureTable = (typeof TABLES)[number];

/** CSV text by table, in archive order. */
export type FixtureMembers = Map<FixtureTable, string>;

/** Changes to a table's CSV text, by table. */
export type FixtureEdits = Partial<Record<FixtureTable, (csv: string) => string>>;

const FOLDER = new URL('./ridb-export/', import.meta.url);

/** A fresh copy of every table's CSV text. An edit that changes nothing is an error. */
export function fixtureMembers(edits: FixtureEdits = {}): FixtureMembers {
  return new Map(
    TABLES.map((table) => {
      const csv = readFileSync(new URL(`${table}_API_v1.csv`, FOLDER), 'utf8');
      const edited = edits[table]?.(csv) ?? csv;
      if (edits[table] && edited === csv) throw new Error(`The edit to ${table} matched nothing.`);
      return [table, edited] as const;
    }),
  );
}

/** What row `n` of each table holds in {@link smallMembers}. A column left out is empty. */
const SMALL_ROWS: Readonly<Record<ExportTable, (n: number) => Record<string, string>>> = {
  Organizations: (n) => ({ OrgID: `${n}`, OrgName: `Agency ${n}`, OrgAbbrevName: `A${n}` }),
  OrgEntities: (n) => ({ EntityID: `f${n}`, OrgID: '0' }),
  Activities: (n) => ({ ActivityID: `${n}`, ActivityName: `ACTIVITY ${n}` }),
  RecAreaAddresses: (n) => ({ RecAreaID: `a${n}`, PostalCode: 'UT', AddressStateCode: '84532' }),
  RecAreas: (n) => ({ RecAreaID: `a${n}`, RecAreaName: `Area ${n}` }),
  FacilityAddresses: (n) => ({ FacilityID: `f${n}`, AddressStateCode: 'UT', PostalCode: '84532' }),
  Facilities: (n) => ({
    FacilityID: `f${n}`,
    FacilityName: `Camp ${n}`,
    FacilityTypeDescription: 'Campground',
    ParentRecAreaID: 'a0',
    FacilityLatitude: '38.5',
    FacilityLongitude: '-109.5',
    Reservable: 'true',
  }),
  RecAreaFacilities: (n) => ({ RecAreaID: 'a0', FacilityID: `f${n}` }),
  EntityActivities: (n) => ({ ActivityID: '0', EntityID: `f${n}` }),
  Links: (n) => ({ EntityID: 'f0', EntityType: 'Asset', URL: `https://camp.example/${n}` }),
  PermitEntranceZones: (n) => ({ PermitEntranceID: `p${n}`, Zone: `Zone ${n}` }),
  PermitEntranceAttributes: (n) => ({ EntityID: `p${n}`, AttributeName: 'Direction' }),
  PermitEntrances: (n) => ({
    PermitEntranceID: `p${n}`,
    FacilityID: 'f0',
    PermitEntranceName: `Entry ${n}`,
  }),
  TourAttributes: (n) => ({ EntityID: `t${n}`, AttributeName: 'Num of Steps' }),
  Tours: (n) => ({ TourID: `t${n}`, FacilityID: 'f0', TourName: `Tour ${n}` }),
  CampsiteAttributes: (n) => ({ EntityID: `s${n}`, AttributeName: 'Shade', AttributeValue: 'Yes' }),
  PermittedEquipment: (n) => ({ CampsiteID: `s${n}`, EquipmentName: 'Tent', MaxLength: '0' }),
  Campsites: (n) => ({
    CampsiteID: `s${n}`,
    FacilityID: 'f0',
    CampsiteName: `Site ${n}`,
    CampsiteType: 'STANDARD NONELECTRIC',
    TypeOfUse: 'Overnight',
  }),
};

/**
 * A made-up export under the published headers, for tests that build many
 * generations or count rows: 10 rows in each table a build reads unless `rows`
 * says otherwise, and none in the rest.
 */
export function smallMembers(rows: Partial<Record<ExportTable, number>> = {}): FixtureMembers {
  return new Map(
    [...fixtureMembers()].map(([table, csv]) => {
      const header = csv.slice(0, csv.indexOf('\n'));
      if (!Object.hasOwn(SMALL_ROWS, table)) return [table, `${header}\n`] as const;
      const columns = header.split(',');
      const lines = Array.from({ length: rows[table as ExportTable] ?? 10 }, (_, n) => {
        const values = SMALL_ROWS[table as ExportTable](n);
        return columns.map((column) => values[column] ?? '').join(',');
      });
      return [table, `${[header, ...lines].join('\n')}\n`] as const;
    }),
  );
}

/** The archive, laid out as the export's packer lays it out. */
export function fixtureZip(members: FixtureMembers = fixtureMembers()): Buffer {
  return zipArchive(
    [...members].map(([table, csv]) => ({ name: `${table}_API_v1.csv`, data: csv })),
  );
}

/** Reads tables from memory, in chunks whose edges fall inside rows, fields, and characters. */
export function memberReader(members: FixtureMembers, chunkBytes = 4093): TableReader {
  return async function* read(table) {
    const csv = members.get(table);
    if (csv === undefined) throw new Error(`The fixture has no ${memberName(table)}.`);
    const bytes = Buffer.from(csv, 'utf8');
    for (let start = 0; start < bytes.length; start += chunkBytes) {
      yield bytes.subarray(start, start + chunkBytes);
    }
  };
}

/** What a load wrote and reported. */
export interface LoadedFixture extends LoadResult {
  /** Open for reading and writing. Close it. */
  db: SqliteHandle;
  file: string;
  phases: BuildPhase[];
  warnings: { details: Record<string, unknown>; message: string }[];
}

/**
 * Runs the real loader over the fixture into a new database file.
 *
 * @throws Whatever the loader throws, with the database closed.
 */
export async function loadFixture(
  edits: FixtureEdits = {},
  file: string = join(tempDir(), 'fixture.db'),
  vehiclePermits: readonly VehiclePermit[] = [],
): Promise<LoadedFixture> {
  const db = await openSqliteHandle(file);
  const phases: BuildPhase[] = [];
  const warnings: LoadedFixture['warnings'] = [];
  try {
    const result = await loadDirectory(
      memberReader(fixtureMembers(edits)),
      db,
      loadStateLocator(),
      {
        vehiclePermits,
        onPhase: (phase) => phases.push(phase),
        pause: () => Promise.resolve(),
        warn: (message, details) => warnings.push({ message, details }),
      },
    );
    return { ...result, db, file, phases, warnings };
  } catch (error) {
    db.close();
    throw error;
  }
}

export interface FixtureDirectory {
  current: CurrentGeneration;
  /** The version folder, which holds the generation and `current.json`. */
  dir: string;
  /** Absolute path of the generation. */
  file: string;
}

/** Builds and publishes a directory from the fixture, leaving it as a finished build does. */
export async function buildFixtureDirectory(
  mirrorDir: string,
  edits: FixtureEdits = {},
  vehiclePermits: readonly VehiclePermit[] = [],
): Promise<FixtureDirectory> {
  const dir = versionDir(mirrorDir);
  const name = `directory-${EXPORT_ETAG.slice(1, 9)}.db`;
  const file = join(dir, name);
  const {
    counts,
    db,
    file: loaded,
    memberRows,
  } = await loadFixture(edits, undefined, vehiclePermits);
  try {
    writeMeta(db, { counts, etag: EXPORT_ETAG, exportDate: EXPORT_DATE });
    // Readers open a DELETE-mode file even from a read-only folder.
    db.prepare('PRAGMA journal_mode = DELETE').get();
  } finally {
    db.close();
  }
  // Copied, because leaving WAL mode under Bun leaves a `-shm` file beside the original.
  mkdirSync(dir, { recursive: true });
  copyFileSync(loaded, file);
  const current: CurrentGeneration = {
    schemaVersion: SCHEMA_VERSION,
    file: name,
    etag: EXPORT_ETAG,
    exportDate: EXPORT_DATE,
    builtAt: '2026-12-22T06:00:00.000Z',
    counts,
    memberRows,
  };
  writeCurrent(dir, current);
  return { current, dir, file };
}

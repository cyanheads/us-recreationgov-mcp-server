/**
 * @fileoverview Tests for the packed site columns: each value of a campsite row
 * comes back as `SiteColumns` documents it, for sites that state everything or
 * nothing, and for more sites than one read holds. Rows are written by hand and
 * read through the driver readers use.
 * @module tests/services/directory/site-columns.test
 */

import { join } from 'node:path';
import { openSqliteHandle, type SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import { describe, expect, it, onTestFinished } from 'vitest';
import { insertInto } from '@/services/directory/insert.js';
import { openReadOnly } from '@/services/directory/read-only-handle.js';
import { TABLES_SQL } from '@/services/directory/schema.js';
import { readSiteColumns, writeSiteColumns } from '@/services/directory/site-columns.js';
import type { CampsiteRow, SiteColumns } from '@/services/directory/types.js';
import { type FixtureEdits, loadFixture } from '../../fixtures/export-fixture.js';
import { tempDir } from '../../fixtures/temp-dir.js';

/** What the table asks of every campsite, for one that states nothing. */
const SILENT = {
  name: 'Site',
  site_type: 'standard',
  also_types: '[]',
  raw_type: 'STANDARD NONELECTRIC',
  usage: 'overnight',
  electric: 0,
  amps: '[]',
  accessible: 0,
  access_ok: 1,
  list_kind: 'none',
  water_proximity: '[]',
  attributes: '{}',
  equipment: '[]',
} as const satisfies Partial<CampsiteRow>;

type Site = Partial<CampsiteRow> & { facility_id: string; rowid: number };

function addFacility(db: SqliteHandle, rowid: number, id: string): void {
  const row = { rowid, id, name: id, kind: 'campground', raw_type: 'Campground', states: '[]' };
  const insert = insertInto(db, 'facility', [...Object.keys(row), 'reservable', 'email_withheld']);
  insert([...Object.values(row), true, false]);
}

function addSite(db: SqliteHandle, site: Site): void {
  const row = { ...SILENT, id: `s${site.rowid}`, ...site };
  insertInto(db, 'campsite', Object.keys(row))(Object.values(row));
}

/** Has `fill` write a database's rows, packs its columns, and reads them back as a server does. */
async function pack(fill: (db: SqliteHandle) => void): Promise<SiteColumns> {
  const file = join(tempDir(), 'directory-test.db');
  const db = await openSqliteHandle(file);
  try {
    db.exec(TABLES_SQL);
    fill(db);
    writeSiteColumns(db);
    db.prepare('PRAGMA journal_mode = DELETE').get();
  } finally {
    db.close();
  }
  return await readColumns(file);
}

async function readColumns(file: string): Promise<SiteColumns> {
  const handle = await openReadOnly(file);
  try {
    return readSiteColumns(handle);
  } finally {
    handle.close();
  }
}

/** One site's value in every column, the equipment it doesn't list left out. */
function siteAt({ equipment, length, ...columns }: SiteColumns, index: number) {
  const limits = Object.entries(equipment).map(([name, data]) => [name, data[index]]);
  return {
    ...Object.fromEntries(Object.entries(columns).map(([name, data]) => [name, data[index]])),
    equipment: Object.fromEntries(limits.filter(([, limit]) => !Number.isNaN(limit))),
  };
}

describe('a site’s columns', () => {
  it('hold what its row states', async () => {
    const columns = await pack((db) => {
      addFacility(db, 3, 'camp');
      addSite(db, {
        rowid: 7,
        facility_id: 'camp',
        site_type: 'group',
        also_types: '["tent_only","other"]',
        usage: 'day',
        electric: 1,
        max_amps: 100,
        water: 1,
        sewer: 0,
        max_people: 6,
        required_min_people: 3,
        tent_pad_length_ft: 11.5,
        tent_pad_width_ft: 9,
        max_vehicles: 2,
        v_ft: 35,
        d_ft: 53.4,
        s_ft: 54.83,
        accessible_basis: 'flag_only',
        pets: 1,
        access_ok: 0,
        list_kind: 'detailed',
        entry: 'parallel',
        water_proximity: '["lakefront","springs"]',
        eq_tent: -1,
        eq_rv: 40.5,
        eq_hammock: 12,
      });
    });
    expect(columns.length).toBe(1);
    expect(siteAt(columns, 0)).toEqual({
      rowid: 7,
      facilityRowid: 3,
      siteType: 3, // fourth in `SITE_TYPES`
      alsoTypes: 0b1000_0000_0000_0010, // second and sixteenth
      usage: 1,
      electric: 1,
      maxAmps: 100,
      water: 1,
      sewer: 0,
      maxPeople: 6,
      requiredMinPeople: 3,
      tentPadLengthFt: 11.5,
      tentPadWidthFt: 9,
      maxVehicles: 2,
      maxVehicleFt: 35,
      drivewayFt: 53.4,
      siteFt: 54.83,
      accessibleBasis: 2,
      pets: 1,
      accessOk: 0,
      listKind: 2,
      drivewayEntry: 0b100, // third in `DRIVEWAY_ENTRIES`
      waterProximity: 0b1_0001, // first and fifth in `WATER_PROXIMITIES`
      equipment: { eq_tent: -1, eq_rv: 40.5, eq_hammock: 12 },
    });
  });

  it('tell what isn’t stated from no and from none', async () => {
    const columns = await pack((db) => {
      addFacility(db, 1, 'camp');
      addSite(db, { rowid: 1, facility_id: 'camp' });
      addSite(db, {
        rowid: 2,
        facility_id: 'camp',
        water: 0,
        sewer: 0,
        pets: 0,
        max_vehicles: 0,
        accessible_basis: 'attribute',
        list_kind: 'coarse',
      });
    });
    const silent = {
      rowid: 1,
      facilityRowid: 1,
      siteType: 0,
      alsoTypes: 0,
      usage: 0,
      electric: 0,
      maxAmps: 0,
      water: -1,
      sewer: -1,
      maxPeople: 0,
      requiredMinPeople: 0,
      tentPadLengthFt: Number.NaN,
      tentPadWidthFt: Number.NaN,
      maxVehicles: -1,
      maxVehicleFt: Number.NaN,
      drivewayFt: Number.NaN,
      siteFt: Number.NaN,
      accessibleBasis: 0,
      pets: -1,
      accessOk: 1,
      listKind: 0,
      drivewayEntry: 0,
      waterProximity: 0,
      equipment: {},
    };
    expect(siteAt(columns, 0)).toEqual(silent);
    expect(siteAt(columns, 1)).toEqual({
      ...silent,
      rowid: 2,
      water: 0,
      sewer: 0,
      pets: 0,
      maxVehicles: 0,
      accessibleBasis: 1,
      listKind: 1,
    });
  });

  it('hold numbers that take more than 16 bits', async () => {
    const columns = await pack((db) => {
      addFacility(db, 65_536, 'camp');
      addSite(db, {
        rowid: 122_000,
        facility_id: 'camp',
        max_people: 999_999,
        max_vehicles: 70_000,
      });
    });
    expect(siteAt(columns, 0)).toMatchObject({
      rowid: 122_000,
      facilityRowid: 65_536,
      maxPeople: 999_999,
      maxVehicles: 70_000,
    });
  });
});

describe('the columns of a directory', () => {
  it('are empty when it has no campsites', async () => {
    const { equipment, length, ...columns } = await pack((db) => addFacility(db, 1, 'camp'));
    expect(length).toBe(0);
    const arrays = [...Object.values(columns), ...Object.values(equipment)];
    expect(arrays).toHaveLength(23 + 15);
    expect(arrays.every((data) => data.length === 0)).toBe(true);
  });

  it('run in the order of the rows, over gaps and past one read', async () => {
    const SITES = 8_001; // 4,000 are read at a time
    const columns = await pack((db) => {
      addFacility(db, 1, 'odd');
      addFacility(db, 2, 'even');
      const { name, ...rest } = SILENT;
      const constants = Object.keys(rest).join(', ');
      db.prepare(
        `INSERT INTO campsite (rowid, id, facility_id, name, v_ft, ${constants})
         WITH RECURSIVE site (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM site WHERE n < ?)
         SELECT 3 * n, 's' || n, iif(n % 2, 'odd', 'even'), ?, n + 0.5, ${Object.keys(rest)
           .map(() => '?')
           .join(', ')} FROM site`,
      ).run(SITES, name, ...Object.values(rest));
    });
    const numbers = Array.from({ length: SITES }, (_, index) => index + 1);
    expect(columns.length).toBe(SITES);
    expect(columns.rowid).toEqual(Int32Array.from(numbers, (n) => 3 * n));
    expect(columns.facilityRowid).toEqual(Int32Array.from(numbers, (n) => (n % 2 ? 1 : 2)));
    expect(columns.maxVehicleFt).toEqual(Float64Array.from(numbers, (n) => n + 0.5));
  });

  /** Packs one site, with `statement` run on the blob of `column` as soon as it is written. */
  const packAltered = (column: string, statement: string) =>
    pack((db) => {
      addFacility(db, 1, 'camp');
      addSite(db, { rowid: 1, facility_id: 'camp' });
      db.exec(
        `CREATE TRIGGER alter_blob AFTER INSERT ON site_column WHEN new.name = '${column}' BEGIN ${statement} WHERE name = new.name; END`,
      );
    });

  // Stands in for a column that this version reads and the file's builder didn't write.
  it.each(['pets', 'drivewayEntry', 'waterProximity'])(
    'can’t be read from a file that lacks %s',
    async (column) => {
      await expect(packAltered(column, 'DELETE FROM site_column')).rejects.toThrow(column);
    },
  );

  it('can’t be read when one was packed for another number of sites, or in another width', async () => {
    const doubled = 'UPDATE site_column SET data = zeroblob(2 * length(data))';
    await expect(packAltered('waterProximity', doubled)).rejects.toThrow(
      /waterProximity .*2 .*1 site/,
    );
    await expect(packAltered('rowid', doubled)).rejects.toThrow('sites');
  });
});

describe('the columns of a loaded export', () => {
  const load = async (edits?: FixtureEdits) => {
    const { db, file } = await loadFixture(edits);
    onTestFinished(() => db.close());
    const columns = await readColumns(file);
    const rowidOf = (id: string) =>
      db.prepare<{ rowid: number }>('SELECT rowid FROM campsite WHERE id = ?').get(id)?.rowid ?? 0;
    return { db, site: (id: string) => siteAt(columns, columns.rowid.indexOf(rowidOf(id))) };
  };

  it('hold the published limits of a site', async () => {
    const { site } = await load();
    expect(site('10207677')).toMatchObject({
      maxVehicleFt: 46,
      drivewayFt: 46,
      listKind: 2,
      equipment: { eq_trailer: 26, eq_fifth_wheel: 26, eq_rv: 46 },
    });
    expect(site('10207677').equipment).not.toHaveProperty('eq_rv_motorhome');
  });

  it('keeps valid dimensions and minima without filling gaps from partial pads', async () => {
    const { site } = await load({
      CampsiteAttributes: (csv) =>
        `${csv}56,Min Num of People,01,10060972,Campsite\n92,Tent Pad Length,11.5,10060972,Campsite\n93,Tent Pad Width,10 ft,10060972,Campsite\n56,Min Num of People,0,10060973,Campsite\n92,Tent Pad Length,99,10060973,Campsite\n93,Tent Pad Width,9,10060973,Campsite\n56,Min Num of People,NA,10060974,Campsite\n92,Tent Pad Length,"15x15, 10x10",10060974,Campsite\n93,Tent Pad Width,0,10060974,Campsite\n`,
    });
    expect(site('10060972')).toMatchObject({
      requiredMinPeople: 1,
      tentPadLengthFt: 11.5,
      tentPadWidthFt: 10,
    });
    expect(site('10060973')).toMatchObject({
      requiredMinPeople: 0,
      tentPadLengthFt: Number.NaN,
      tentPadWidthFt: 9,
    });
    expect(site('10060974')).toMatchObject({
      requiredMinPeople: 0,
      tentPadLengthFt: Number.NaN,
      tentPadWidthFt: Number.NaN,
    });
  });

  /** A second row for a name that campsite 10158221 already has: 8 people, and 50 ft for an RV. */
  const repeated: FixtureEdits = {
    CampsiteAttributes: (csv) =>
      `${csv}1,Max Num of People,5,10158221,Campsite\n1,Max Num of People, ,10158221,Campsite\n`,
    PermittedEquipment: (csv) => `${csv}10158221,31,RV\n`,
  };

  it('hold the last of two values a site states under one name', async () => {
    const { site } = await load(repeated);
    expect(site('10158221')).toMatchObject({ maxPeople: 5, equipment: { eq_rv: 31 } });
  });

  it('come from sites that each count once toward an attribute, repeated or not', async () => {
    const count = "SELECT site_count AS n FROM attribute WHERE name = 'Max Num of People'";
    const { db: before } = await load();
    const { db: after } = await load(repeated);
    expect(after.prepare(count).get()).toEqual(before.prepare(count).get());
  });
});

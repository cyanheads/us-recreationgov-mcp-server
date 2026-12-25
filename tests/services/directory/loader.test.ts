/**
 * @fileoverview Tests for the loader over the fixture export: what each table
 * holds, how states and points are decided, and the exports it must refuse.
 * Expected values are read off the published rows.
 * @module tests/services/directory/loader.test
 */

import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { insertInto } from '@/services/directory/insert.js';
import {
  type FixtureEdits,
  type LoadedFixture,
  loadFixture,
} from '../../fixtures/export-fixture.js';

let loaded: LoadedFixture;
beforeAll(async () => {
  loaded = await loadFixture();
});
afterAll(() => loaded.db.close());

const opened: SqliteHandle[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

/** Loads an edited export; its database closes with the test. */
async function loadEdited(edits: FixtureEdits): Promise<LoadedFixture> {
  const result = await loadFixture(edits);
  opened.push(result.db);
  return result;
}

type Row = Record<string, unknown>;
/** One row of a table by ID, with only the columns named. */
const row = (db: SqliteHandle, table: string, id: string, columns: string): Row | undefined =>
  db.prepare<Row>(`SELECT ${columns} FROM ${table} WHERE id = ?`).get(id);
const all = (db: SqliteHandle, sql: string): Row[] => db.prepare<Row>(sql).all();

describe('loadDirectory', () => {
  it('counts what the directory holds and lacks', () => {
    expect(loaded.counts).toEqual({
      areas: 17,
      facilities: 22,
      campgrounds: 12,
      campgroundsWithoutCoordinates: 1,
      campgroundsWithoutSites: 2,
      campsites: 208,
      managementSites: 31,
      facilitiesWithoutState: 1,
      facilitiesWithoutAgency: 2,
      permitEntries: 11,
      entriesWithoutFacility: 1,
      tours: 22,
    });
    expect(loaded.memberRows).toMatchObject({
      CampsiteAttributes: 3795,
      Campsites: 208,
      Facilities: 22,
      PermitEntrances: 12,
      PermittedEquipment: 1102,
    });
    expect(loaded.phases).toEqual(['loading', 'indexing']);
  });

  it('reports rows that point at nothing', () => {
    expect(loaded.warnings).toEqual([
      {
        message: expect.stringContaining('pointing at nothing'),
        details: { attributeRows: 2, equipmentRows: 1, campsites: 0 },
      },
    ]);
  });

  it('loads the same directory from a header that gained and reordered columns', async () => {
    const { counts, db } = await loadEdited({
      PermitEntranceZones: () =>
        'Zone,Color,PermitEntranceID,PermitEntranceZoneID\nMt Whitney,red,155,52558\n',
    });
    expect(counts).toEqual(loaded.counts);
    expect(row(db, 'permit_entry', '155', 'zone')).toEqual({ zone: 'Mt Whitney' });
  });
});

describe('points and states', () => {
  it.each([
    ['its own point', '10207636', 35.636905, -83.936143, null, ['TN'], 'coordinates'],
    [
      'its point over an address elsewhere',
      '258617',
      36.60446,
      -83.632539,
      null,
      ['VA'],
      'coordinates',
    ],
    [
      'its point over three default addresses',
      '239049',
      43.1849,
      -111.1003,
      null,
      ['ID'],
      'coordinates',
    ],
    [
      'the mean of its three sites',
      '10060971',
      38.149426,
      -109.780761,
      'sites',
      ['UT'],
      'coordinates',
    ],
    [
      'the one site that has a point',
      '10314707',
      47.06263,
      -121.218613,
      'sites',
      ['WA'],
      'coordinates',
    ],
    [
      'a swapped pair',
      '22e27bba-f6a1-11ea-ab86-ea94e31cc891',
      32.89521,
      -87.780627,
      'corrected',
      ['AL'],
      'coordinates',
    ],
    [
      'a longitude without its minus',
      'AP22173',
      37.793525,
      -111.415075,
      'corrected',
      ['UT'],
      'coordinates',
    ],
    ['a pair nothing repairs, and its address', '256494', -73.073, 38.858, null, ['CO'], 'address'],
    ['three addresses without a point', '238992', null, null, null, ['ID', 'UT', 'WY'], 'address'],
    ['its area when it has neither', '10086910', null, null, null, ['CO'], 'parent_area'],
    ['nothing outside every state', '210635', 48.8719, 2.2188, null, [], null],
  ])('come from %s', (_what, id, lat, lon, coord_source, states, state_source) => {
    expect(row(loaded.db, 'facility', id, 'lat, lon, coord_source, states, state_source')).toEqual({
      lat,
      lon,
      coord_source,
      states: JSON.stringify(states),
      state_source,
    });
  });

  it.each<[what: string, published: string, lat: number | null, lon: number | null]>([
    ['as published', '-83.632370,36.603622', 36.603622, -83.63237],
    ['with latitude and longitude swapped', '36.603622,-83.632370', 36.603622, -83.63237],
    ['swapped, and off the globe that way', '35.03,-111.463333', 35.03, -111.463333],
    ['without the minus sign', '83.632370,36.603622', 36.603622, -83.63237],
    ['without the minus sign, in Alaska', '149.9,61.2', 61.2, -149.9],
    ['in Guam', '144.8,13.45', 13.45, 144.8],
    ['in American Samoa', '-170.7,-14.3', -14.3, -170.7],
    ['off the globe whichever way it is read', '-100,-120', null, null],
  ])('of a campsite come out right when published %s', async (_what, published, lat, lon) => {
    const { db } = await loadEdited({
      // The date moves too, since an edit has to change something.
      Campsites: (csv) => csv.replace('-83.632370,36.603622,2021-10-25', `${published},2021-10-26`),
    });
    expect(row(db, 'campsite', '10158182', 'lat, lon')).toEqual({ lat, lon });
  });

  it('fill the state link table', () => {
    const states = all(loaded.db, "SELECT state FROM facility_state WHERE facility_id = '238992'");
    expect(states.map(({ state }) => state)).toEqual(['ID', 'UT', 'WY']);
  });

  it('take an area’s addresses before its centre point', () => {
    expect(row(loaded.db, 'area', '1024', 'states, state_source, lat')).toEqual({
      states: '["ID","UT","WY"]',
      state_source: 'address',
      lat: 43.5089,
    });
  });

  it('take an area’s centre point when it has no address', () => {
    expect(row(loaded.db, 'area', '3120', 'states, state_source')).toEqual({
      states: '["UT"]',
      state_source: 'coordinates',
    });
  });

  it('read an area address whichever way round its state and ZIP are', async () => {
    const address = "SELECT state, postal_code FROM address WHERE entity_id = '273'";
    expect(all(loaded.db, address)).toEqual([{ state: 'KS', postal_code: '66524' }]);
    const { db } = await loadEdited({
      RecAreaAddresses: (csv) =>
        csv.replace('PostalCode,AddressStateCode', 'AddressStateCode,PostalCode'),
    });
    expect(all(db, address)).toEqual([{ state: 'KS', postal_code: '66524' }]);
  });

  it('take no ZIP code from text without a digit in it', async () => {
    const { db } = await loadEdited({
      RecAreaAddresses: (csv) => csv.replace('66524', 'STATE MAPPING BROKEN'),
    });
    expect(all(db, "SELECT state, postal_code FROM address WHERE entity_id = '273'")).toEqual([
      { state: 'KS', postal_code: null },
    ]);
  });

  it('read an address without its tags, the parts on one line', async () => {
    const { db } = await loadEdited({
      // The markup is what the export has for other addresses.
      FacilityAddresses: (csv) =>
        csv.replace(
          '232447,Mailing,PO BOX 577,,,Yosemite National Park,CA,95389,USA',
          '232447,Mailing,"Upper Pines,<br>PO BOX 577","Suite 3,",<p>Rear</p>,Yosemite<br>Valley<br />,CA,95389,<p>USA</p>',
        ),
    });
    const mailing =
      "SELECT street, city, country FROM address WHERE entity_id = '232447' AND type = 'Mailing'";
    expect(all(loaded.db, mailing)).toEqual([
      { street: 'PO BOX 577', city: 'Yosemite National Park', country: 'USA' },
    ]);
    expect(all(db, mailing)).toEqual([
      {
        street: 'Upper Pines, PO BOX 577, Suite 3, Rear',
        city: 'Yosemite, Valley',
        country: 'USA',
      },
    ]);
  });

  it('drop an address whose state is broken', async () => {
    const { db } = await loadEdited({
      FacilityAddresses: (csv) =>
        csv.replace(
          '20246904,239049,Default,,,,,WY',
          '20246904,239049,Default,,,,,STATE MAPPING BROKEN',
        ),
    });
    expect(all(db, "SELECT state FROM address WHERE entity_id = '239049'")).toEqual(
      expect.arrayContaining([{ state: 'ID' }, { state: 'UT' }]),
    );
    expect(
      all(db, "SELECT state FROM address WHERE entity_id = '239049' AND state = 'WY'"),
    ).toEqual([]);
  });

  it('come from the sites when a campground’s own pair is off the globe', async () => {
    const { db } = await loadEdited({
      Facilities: (csv) =>
        csv.replace(/(\n10060971,[\s\S]*?),0\.000000,0\.000000,/, '$1,-111.0,-109.8,'),
    });
    expect(row(db, 'facility', '10060971', 'coord_source')).toEqual({ coord_source: 'sites' });
  });
});

describe('facilities', () => {
  it.each([
    ['10207636', 'campground'],
    ['233273', 'permit'],
    ['10086910', 'timed_entry'],
    ['234640', 'ticket'],
    ['AP22173', 'day_pass'],
    ['210635', 'other'],
    ['256494', 'other'],
  ])('%s is a %s', (id, kind) => {
    expect(row(loaded.db, 'facility', id, 'kind')).toEqual({ kind });
  });

  it.each([
    ['its own', '232147', 'FS'],
    ['its area’s', '10086910', 'NPS'],
    ['none', '210635', null],
  ])('take %s agency', (_whose, id, agency) => {
    expect(row(loaded.db, 'facility', id, 'agency')).toEqual({ agency });
  });

  it('keep a parent area only when the export has it', () => {
    expect(row(loaded.db, 'facility', '10207636', 'area_id')).toEqual({ area_id: '2739' });
    expect(row(loaded.db, 'facility', '22e27bba-f6a1-11ea-ab86-ea94e31cc891', 'area_id')).toEqual({
      area_id: null,
    });
    expect(
      all(loaded.db, "SELECT area_id FROM facility_area WHERE facility_id = '10207636'"),
    ).toEqual([{ area_id: '2739' }]);
    expect(all(loaded.db, "SELECT * FROM facility_area WHERE area_id = '1055'")).toEqual([]);
  });

  it('carry counts, contacts, and the date of their first site', () => {
    expect(
      row(
        loaded.db,
        'facility',
        '234640',
        'tour_count, entry_count, city, phone, email, reservable',
      ),
    ).toEqual({
      tour_count: 20,
      entry_count: 0,
      city: 'Mammoth Cave',
      phone: '555-555-0100',
      email: 'office@example.org',
      reservable: 1,
    });
    expect(row(loaded.db, 'facility', '10158475', 'phone, email, email_withheld, city')).toEqual({
      phone: null,
      email: null,
      email_withheld: 0,
      city: 'Fort Valley',
    });
    expect(row(loaded.db, 'facility', '10060971', 'first_site_created')).toEqual({
      first_site_created: '2020-06-25',
    });
  });

  it('withhold a personal email address', async () => {
    const { db } = await loadEdited({
      Facilities: (csv) =>
        csv.replace(/(\n234640,[\s\S]*?)office@example\.org/, '$1site.host@gmail.com'),
    });
    expect(row(db, 'facility', '234640', 'email, email_withheld')).toEqual({
      email: null,
      email_withheld: 1,
    });
  });

  it('leave out a phone number that is only a placeholder', async () => {
    const isPlaceholder = (csv: string) => csv.replaceAll('555-555-0100', '1111111111');
    const { db } = await loadEdited({ Facilities: isPlaceholder, RecAreas: isPlaceholder });
    expect(row(loaded.db, 'area', '1064', 'phone')).toEqual({ phone: '555-555-0100' });
    expect(row(db, 'area', '1064', 'phone')).toEqual({ phone: null });
    expect(row(db, 'facility', '234640', 'phone')).toEqual({ phone: null });
  });

  it('hold their long text as Markdown', () => {
    const { description } = row(loaded.db, 'facility', '232147', 'description') as Row;
    expect(description).toMatch(/^## Overview\n\nPinegrove Campground sits/);
  });

  it('keep web links once and leave out a tour’s, which can share an area’s ID', async () => {
    const { db } = await loadEdited({
      Links: (csv) =>
        [
          csv.trimEnd(),
          'a,Map,273,Asset,Lake map,,https://lake.example/map',
          'b,Map,273,Asset,Lake map,,https://lake.example/map',
          'c,Map,273,Asset,Office,,mailto:office@example.org',
          'd,Map,273,Tour,Tour map,,https://tour.example/map',
          '',
        ].join('\n'),
    });
    const titles = all(
      db,
      "SELECT title FROM link WHERE entity_id = '273' AND url LIKE '%example%'",
    );
    expect(titles).toEqual([{ title: 'Lake map' }]);
    const links = all(loaded.db, 'SELECT url FROM link');
    expect(links.length).toBeGreaterThan(20);
    expect(links.every(({ url }) => /^https?:\/\//i.test(String(url)))).toBe(true);
  });
});

describe('keywords and directions', () => {
  /** Adds one record per value, with the value in both fields. */
  const addRecords =
    (idColumn: string, directions: string, values: readonly string[]) =>
    (csv: string): string => {
      const header = csv.slice(0, csv.indexOf('\n')).split(',');
      const rows = values.map((value, n) => {
        const fields: Record<string, string> = {
          [idColumn]: `none-${n}`,
          Keywords: value,
          [directions]: value,
        };
        return header.map((column) => fields[column] ?? '').join(',');
      });
      return `${csv.trimEnd()}\n${rows.join('\n')}\n`;
    };
  const loadValues = async (values: readonly string[]) => {
    const { db } = await loadEdited({
      Facilities: addRecords('FacilityID', 'FacilityDirections', values),
      RecAreas: addRecords('RecAreaID', 'RecAreaDirections', values),
    });
    return ['facility', 'area'].map((table) =>
      values.map((_, n) => row(db, table, `none-${n}`, 'keywords, directions')),
    );
  };

  it('are not stated when None is all they say', async () => {
    const values = ['None', 'none', 'NONE', '  None '];
    const unstated = values.map(() => ({ keywords: null, directions: null }));
    expect(await loadValues(values)).toEqual([unstated, unstated]);
  });

  it('stay when they only contain the word', async () => {
    const values = ['None of the roads are plowed', 'Nonesuch', 'none;camping', 'Fees: None'];
    const stated = values.map((value) => ({ keywords: value, directions: value }));
    expect(await loadValues(values)).toEqual([stated, stated]);
  });

  it('are not stated when None is all the directions’ markup holds', async () => {
    const { db } = await loadEdited({
      Facilities: addRecords('FacilityID', 'FacilityDirections', ['<p>None</p>']),
    });
    expect(row(db, 'facility', 'none-0', 'directions')).toEqual({ directions: null });
  });
});

describe('campsites', () => {
  const LIMITS = 'v_ft, d_ft, eq_trailer, eq_fifth_wheel, eq_rv, eq_rv_motorhome, list_kind';

  it.each([
    ['10207677', 46, 46, 26, 26, 46, null, 'detailed'],
    ['10207682', 36, 39, -1, -1, -1, null, 'detailed'],
    ['10207679', 20, 24, -1, -1, -1, null, 'detailed'],
    ['10207673', null, null, -1, -1, -1, null, 'detailed'],
    ['10158221', 50, 61, 45, 45, 50, null, 'detailed'],
    ['53617', 42, null, 42, null, 42, null, 'coarse'],
    ['28654', 102, null, 102, null, 102, null, 'coarse'],
    ['92675', 40, 40, null, null, null, -1, 'coarse'],
  ])('%s has the limits its rows publish', (id, v, d, trailer, fifth, rv, motorhome, kind) => {
    expect(row(loaded.db, 'campsite', id, LIMITS)).toEqual({
      v_ft: v,
      d_ft: d,
      eq_trailer: trailer,
      eq_fifth_wheel: fifth,
      eq_rv: rv,
      eq_rv_motorhome: motorhome,
      list_kind: kind,
    });
  });

  it('hold parsed values beside the raw ones', () => {
    const site = row(
      loaded.db,
      'campsite',
      '10158221',
      'electric, max_amps, amps, water, sewer, max_people, max_vehicles, s_ft, clearance_ft, entry, surface, shade, water_proximity, pets, access_ok, "usage", attributes, equipment',
    ) as Row;
    expect(site).toMatchObject({
      electric: 1,
      max_amps: 50,
      amps: '[50]',
      water: 0,
      sewer: null,
      max_people: 8,
      max_vehicles: null,
      s_ft: null,
      clearance_ft: 14,
      entry: 'back_in',
      surface: 'paved',
      shade: 'yes',
      water_proximity: '[]',
      pets: 1,
      access_ok: 1,
      usage: 'overnight',
    });
    expect(JSON.parse(String(site.attributes))).toMatchObject({
      'Site Length': '0',
      'Site Access': 'Drive-In',
    });
    const equipment = JSON.parse(String(site.equipment));
    expect(equipment).toHaveLength(11);
    expect(equipment).toContainEqual({ name: 'FIFTH WHEEL', max_length_ft: 45 });
    expect(equipment).toContainEqual({ name: 'LARGE TENT OVER 9X12`' });
  });

  it('list each kind of water a site is on', async () => {
    const water = (db: SqliteHandle, id: string) =>
      row(db, 'campsite', id, 'water_proximity')?.water_proximity;
    expect(water(loaded.db, '10004590')).toBe('["lakefront"]');
    const { db } = await loadEdited({
      CampsiteAttributes: (csv) =>
        `${csv}72,Proximity to Water,"Riverfront,Springs",10158221,Campsite\n72,Proximity to Water,N/A,10207677,Campsite\n`,
    });
    expect(water(db, '10158221')).toBe('["riverfront","springs"]');
    expect(water(db, '10207677')).toBe('[]');
  });

  it('leave out an attribute RIDB gives no name', async () => {
    const { db } = await loadEdited({
      CampsiteAttributes: (csv) =>
        `${csv}10590,,Riverfront,10158221,Campsite\n10590, ,Lakefront,10207677,Campsite\n`,
    });
    expect(all(db, "SELECT name FROM attribute WHERE trim(name) = ''")).toEqual([]);
    expect(all(db, 'SELECT count(*) AS n FROM attribute')).toEqual([{ n: 68 }]);
    for (const id of ['10158221', '10207677']) {
      const site = row(db, 'campsite', id, 'attributes, water_proximity') as Row;
      expect(site).toEqual(row(loaded.db, 'campsite', id, 'attributes, water_proximity'));
      expect(
        Object.keys(JSON.parse(String(site.attributes))).map((name) => name.trim()),
      ).not.toContain('');
      // Nothing says that its value is about water.
      expect(site.water_proximity).toBe('[]');
    }
  });

  it('leave out sites held back from the public', () => {
    expect(all(loaded.db, 'SELECT count(*) AS n FROM campsite')).toEqual([{ n: 208 - 31 }]);
    expect(all(loaded.db, "SELECT id FROM campsite WHERE raw_type = 'MANAGEMENT'")).toEqual([]);
  });

  it('mark day use from the published use', () => {
    expect(row(loaded.db, 'campsite', '10004590', '"usage", site_type, electric')).toEqual({
      usage: 'day',
      site_type: 'day_use',
      electric: 1,
    });
  });

  it('say whether access is marked by an attribute or by the flag alone', async () => {
    const basis = 'accessible, accessible_basis';
    expect(row(loaded.db, 'campsite', '10158476', basis)).toEqual({
      accessible: 1,
      accessible_basis: 'flag_only',
    });
    expect(row(loaded.db, 'campsite', '53617', basis)).toEqual({
      accessible: 0,
      accessible_basis: null,
    });
    const { db } = await loadEdited({
      CampsiteAttributes: (csv) => `${csv}1,Accessible Occupant Message,Y,10158476,Campsite\n`,
    });
    expect(row(db, 'campsite', '10158476', basis)).toEqual({
      accessible: 1,
      accessible_basis: 'attribute',
    });
  });

  it('let the type decide power, and amps only when it names none', async () => {
    const { db } = await loadEdited({
      Campsites: (csv) =>
        csv
          .replace(/\n(28654,[^,]*,[^,]*),STANDARD ELECTRIC/, '\n$1,STANDARD NONELECTRIC')
          .replace(/\n(10158221,[^,]*,[^,]*),STANDARD ELECTRIC/, '\n$1,BOAT IN'),
    });
    const power = 'site_type, electric, max_amps, amps';
    expect(row(db, 'campsite', '28654', power)).toEqual({
      site_type: 'standard',
      electric: 0,
      max_amps: null,
      amps: '[]',
    });
    expect(row(db, 'campsite', '10158221', power)).toEqual({
      site_type: 'boat_in',
      electric: 1,
      max_amps: 50,
      amps: '[50]',
    });
  });

  it('store an unknown type as other and report it', async () => {
    const { db, warnings } = await loadEdited({
      Campsites: (csv) =>
        csv.replace(/\n(53617,[^,]*,[^,]*),STANDARD NONELECTRIC/, '\n$1,TREEHOUSE'),
    });
    expect(row(db, 'campsite', '53617', 'site_type, raw_type')).toEqual({
      site_type: 'other',
      raw_type: 'TREEHOUSE',
    });
    expect(warnings).toContainEqual({
      message: expect.stringContaining('types'),
      details: { types: { TREEHOUSE: 1 } },
    });
  });

  // A number past 2^53 binds as REAL, which a STRICT INTEGER column refuses: one typed value among
  // 2.5 million rows would fail every build.
  it('survive an absurd number in a count', async () => {
    const { db } = await loadEdited({
      CampsiteAttributes: (csv) =>
        csv.replace('Max Num of People,8,', `Max Num of People,${'9'.repeat(20)},`),
    });
    expect(all(db, 'SELECT count(*) AS n FROM campsite')).toEqual([{ n: 208 - 31 }]);
  });
});

describe('permit entries and tours', () => {
  it('carry the entry’s zone, rules, and place', () => {
    expect(row(loaded.db, 'permit_entry', '166', 'zone, district, town, lat, type')).toEqual({
      zone: 'Mt. Whitney Trail',
      district: 'John Muir',
      town: 'Lone Pine - John Muir',
      lat: null,
      type: 'Entry Point',
    });
    const entry = row(
      loaded.db,
      'permit_entry',
      '166',
      'description, important_information, directions, parking',
    ) as Row;
    expect(entry.description).toMatch(
      /^The classic Mt\.Whitney trail\.\n\nThe Mount Whitney trail/,
    );
    expect(entry.important_information).toMatch(/^\*\*General Notes:\*\*/);
    expect(entry.directions).toMatch(/^From Lone Pine, CA/);
    expect(entry.parking).toMatch(/^Parking is available at Whitney Portal/);
    expect(row(loaded.db, 'permit_entry', '1', 'lat, lon')).toEqual({
      lat: 48.0625,
      lon: -90.439444,
    });
    expect(row(loaded.db, 'permit_entry', '555', 'id')).toBeUndefined();
    expect(row(loaded.db, 'facility', '233273', 'entry_count')).toEqual({ entry_count: 5 });
  });

  const TOUR = 'duration_minutes, effort, effort_text, distance_miles, steps, accessible';

  it.each([
    ['106', 75, 'easy', 'Easy', 0.25, 18, 0],
    ['219', 120, 'easy', 'Easy', 0.5, null, 1],
    ['99', 135, 'easy', 'Easy', 1, 40, 0],
    ['96', 360, 'strenuous', 'Difficult', 6, 500, 0],
    ['10086911', 180, null, null, null, null, 0],
  ])('carry the traits of tour %s', (id, minutes, effort, text, miles, steps, accessible) => {
    expect(row(loaded.db, 'tour', id, TOUR)).toEqual({
      duration_minutes: minutes,
      effort,
      effort_text: text,
      distance_miles: miles,
      steps,
      accessible,
    });
  });

  it('leave a placeholder of 0 steps or 1 minute unstated', async () => {
    const { db } = await loadEdited({
      TourAttributes: (csv) => csv.replace('Num of Steps,500,96,', 'Num of Steps,0,96,'),
      Tours: (csv) => csv.replace(/\n(96,[\s\S]*?),360,/, '\n$1,1,'),
    });
    expect(row(db, 'tour', '96', 'steps, duration_minutes')).toEqual({
      steps: null,
      duration_minutes: null,
    });
  });
});

describe('an export that must be refused', () => {
  const rejected = (check: string) =>
    expect.objectContaining({
      data: expect.objectContaining({ reason: 'export_rejected', check }),
    });

  it.each([
    [
      'a missing column',
      { Tours: (csv: string) => csv.replace('TourDuration', 'Minutes') },
      'missing_column',
    ],
    ['a short row', { Links: (csv: string) => `${csv}1,Map,2739\n` }, 'field_count'],
    [
      '3 of 208 campsites without a facility',
      { Facilities: (csv: string) => csv.replace('\n10060971,', '\n91,') },
      'orphan_campsites',
    ],
  ])('has %s', async (_what, edits, check) => {
    await expect(loadFixture(edits)).rejects.toEqual(rejected(check));
  });

  it('is not one with under 1% of campsites astray', async () => {
    const { counts, warnings } = await loadEdited({
      Facilities: (csv) => csv.replace('\n10004589,', '\n91,'),
    });
    expect(counts.campsites).toBe(208);
    expect(warnings[0]?.details).toMatchObject({ campsites: 2 });
  });

  // An upstream slip that repeats an ID must not hold back every later export.
  it('keeps the first of two rows with one ID and says so', async () => {
    const { db, counts, warnings } = await loadEdited({
      Facilities: (csv) => csv.replace('\nAP22173,', '\n210635,'),
    });
    expect(counts.facilities).toBe(21);
    expect(db.prepare('SELECT count(*) AS n FROM facility WHERE id = ?').get('210635')).toEqual({
      n: 1,
    });
    expect(warnings).toContainEqual({
      message: 'Rows repeating the ID of an earlier row were left out.',
      details: { table: 'Facilities', ids: ['210635'] },
    });
  });

  it('keeps one name for two organizations that share an abbreviation', async () => {
    const { db } = await loadEdited({ Organizations: (csv) => csv.replace(',FS,', ',BLM,') });
    expect(db.prepare("SELECT count(*) AS n FROM agency WHERE abbreviation = 'BLM'").get()).toEqual(
      {
        n: 1,
      },
    );
  });
});

describe('insertInto', () => {
  it('refuses a row that does not fit its columns', () => {
    const insert = insertInto(loaded.db, 'activity', ['id', 'name']);
    expect(() => insert(['1'])).toThrow('activity takes 2 values, got 1.');
  });
});

/**
 * @fileoverview Tests for the filters every finder shares: resolving a state, an
 * agency, and an activity as people write them, distances, and the records that
 * pass or miss by one filter. Counts come from the published CSV rows.
 * @module tests/services/query/filters.test
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Directory, getDirectory } from '@/services/directory/directory-store.js';
import {
  distanceMiles,
  type Finder,
  filterNames,
  type PlaceInput,
  placeFilters,
  readCandidates,
  readNames,
  readNearMisses,
  resolveActivity,
  resolveAgency,
  resolveState,
  sortOut,
} from '@/services/query/filters.js';
import { addCampgrounds, useDirectory } from '../../tools/harness.js';

const CAMPGROUNDS: Finder = {
  table: 'facility',
  place: 'facility',
  from: 'facility',
  scope: "facility.kind = 'campground'",
  search: 'facility_fts',
  page: { kind: 'facility', id: 'facility.id' },
};
const PINEGROVE = '232147';
const LOOK_ROCK = '10207636';
const BIG_CREEK = '238992';
const FLAGSTAFF = { latitude: 35.1983, longitude: -111.6513, radius_miles: 50 };

/** The error a resolver throws. */
function errorOf(act: () => unknown): { data?: { reason?: string }; message: string } {
  try {
    act();
  } catch (error) {
    return error as { data?: { reason?: string }; message: string };
  }
  throw new Error('Nothing was thrown.');
}

describe('resolving names', () => {
  useDirectory();
  let directory: Directory;
  beforeAll(async () => {
    directory = await getDirectory(new AbortController().signal);
  });
  afterAll(() => directory[Symbol.dispose]());

  it.each([
    ['ut', 'UT'],
    ['Utah', 'UT'],
    ['  new   mexico ', 'NM'],
    ['PUERTO RICO', 'PR'],
  ])('reads the state %j as %s', (text, code) => {
    expect(resolveState(text)).toBe(code);
  });

  it('suggests up to three states, and none when nothing is close', () => {
    const close = errorOf(() => resolveState('Carolina'));
    expect(close.data?.reason).toBe('unknown_state');
    expect(close.message).toContain('North Carolina (NC)');
    expect(close.message).toContain('South Carolina (SC)');
    // Four names are close to this one.
    const { message } = errorOf(() => resolveState('Samoan Islands'));
    expect(message.match(/\([A-Z]{2}\)/g)).toHaveLength(3);
    expect(errorOf(() => resolveState('zzz')).message).toBe(
      'No state or territory is named "zzz".',
    );
  });

  it.each([
    ['fs', 'FS'],
    ['USFS', 'FS'],
    ['Forest Service', 'FS'],
    ['U.S. Forest Service', 'FS'],
    ['USDA Forest Service', 'FS'],
    ['US Fish & Wildlife Service', 'FWS'],
    ['usfws', 'FWS'],
    ['ACE', 'USACE'],
    ['COE', 'USACE'],
    ['Corps of Engineers', 'USACE'],
    ['army corps of engineers', 'USACE'],
    ['USBR', 'BOR'],
    ['bureau of reclamation', 'BOR'],
    ['the US Forest Service', 'FS'],
    ['BLM', 'BLM'],
  ])('reads the agency %j as %s', (text, abbreviation) => {
    expect(resolveAgency(directory.handle, text)).toBe(abbreviation);
  });

  // "the" is dropped only in front of US, USDA, or United States.
  it('reads an agency’s name after "the" without a country in it', () => {
    expect(resolveAgency(directory.handle, 'the National Park Service')).toBe('NPS');
  });

  it('refuses an agency it can’t place', () => {
    const { data, message } = errorOf(() => resolveAgency(directory.handle, 'Parks Service'));
    expect(data?.reason).toBe('unknown_agency');
    expect(message).toContain('"National Park Service" (NPS)');
    expect(errorOf(() => resolveAgency(directory.handle, "' OR 1=1")).data?.reason).toBe(
      'unknown_agency',
    );
  });

  it.each([
    ['8', '8'],
    ['Historic & Cultural Site', '8'],
    ['historic and cultural site', '8'],
    ['fire lookouts / cabins overnight', '30'],
    ['trails, horse', '100075'],
  ])('reads the activity %j as %s', (text, id) => {
    expect(resolveActivity(directory.handle, text).ids).toEqual([id]);
  });

  it('refuses part of an activity’s name', () => {
    const { data, message } = errorOf(() => resolveActivity(directory.handle, 'kayak'));
    expect(data?.reason).toBe('unknown_activity');
    expect(message).toContain('"KAYAKING" (100007)');
  });

  it('identifies a facility ID passed as an area ID', () => {
    const filters = placeFilters(directory, { area_id: PINEGROVE }, 'facility');
    expect(filters.notices.join(' ')).toContain('232147 is a facility_id');
  });
});

describe('distanceMiles', () => {
  it.each([
    ['Seattle to New York', [47.6062, -122.3321], [40.7128, -74.006], 2401.955],
    ['across the antimeridian', [51.9, 179.5], [51.9, -179.5], 42.633],
    ['pole to pole', [90, 0], [-90, 0], 12436.937],
    ['one degree of latitude', [0, 0], [1, 0], 69.094],
    ['a point to itself', [35, -111], [35, -111], 0],
  ] as const)('measures %s', (_what, [latitude, longitude], [lat, lon], miles) => {
    expect(distanceMiles({ latitude, longitude, radius_miles: 1 }, lat, lon)).toBeCloseTo(miles, 2);
  });
});

describe('reading records', () => {
  useDirectory(
    addCampgrounds([
      { id: 'east', name: 'East', latitude: 52, longitude: 179.9 },
      { id: 'west', name: 'West', latitude: 52, longitude: -179.9 },
      { id: 'bare', name: '' },
    ]),
  );

  async function read(input: PlaceInput) {
    using directory = await getDirectory(new AbortController().signal);
    const filters = placeFilters(directory, input, 'facility');
    const options = { includeUnlisted: false };
    return {
      names: filterNames(filters),
      passing: readCandidates(directory, CAMPGROUNDS, filters, options),
      misses: new Map(
        readNearMisses(directory, CAMPGROUNDS, filters, options).map((row) => [row.id, row]),
      ),
    };
  }

  it('reaches across the antimeridian', async () => {
    const { passing } = await read({ near: { latitude: 52, longitude: 180, radius_miles: 5 } });
    const { shown, unplaced } = sortOut(passing);
    expect(shown.map(({ id }) => id)).toEqual(['east', 'west']);
    expect(shown[0]?.distanceMiles).toBeCloseTo(4.254, 2);
    // Big Creek and the unnamed one have no point.
    expect(unplaced).toBe(2);
  });

  it('marks what each near miss fails', async () => {
    const { misses, names, passing } = await read({
      state: 'TN',
      agency: 'NPS',
      query: 'rock',
      near: FLAGSTAFF,
    });
    expect(names).toEqual(['state', 'agency', 'query', 'near']);
    expect(sortOut(passing).shown).toEqual([]);
    // Look Rock is the right place under the right agency, only far away.
    expect(misses.get(LOOK_ROCK)).toMatchObject({ failed: 0b1000 });
    expect(misses.get(LOOK_ROCK)?.distanceMiles).toBeCloseTo(1555.69, 1);
    // Pinegrove is near and fails three.
    expect(misses.has(PINEGROVE)).toBe(false);
  });

  it('counts a record without a point as out of reach', async () => {
    const { misses } = await read({ near: FLAGSTAFF });
    expect(misses.get(PINEGROVE)).toMatchObject({ failed: 0, isUnplaced: false });
    expect(misses.get(BIG_CREEK)).toMatchObject({ failed: 1, isUnplaced: true });
    expect(misses.get(BIG_CREEK)).not.toHaveProperty('distanceMiles');
  });

  it('names records by ID, the ID included where RIDB gives no name', async () => {
    using directory = await getDirectory(new AbortController().signal);
    const found = readNames(directory, 'facility', [PINEGROVE, 'bare', 'nope']);
    expect([...found]).toEqual(
      expect.arrayContaining([
        [PINEGROVE, '"PINEGROVE"'],
        ['bare', '(unnamed) bare'],
      ]),
    );
    expect(found.size).toBe(2);
  });
});

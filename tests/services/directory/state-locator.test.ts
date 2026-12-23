/**
 * @fileoverview Tests for state names and for placing points: real places
 * against the packaged polygons, and exact edges against square states.
 * @module tests/services/directory/state-locator.test
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  loadStateLocator,
  parseState,
  STATES,
  type StateBoundaries,
  StateLocator,
} from '@/services/directory/state-locator.js';
import { tempDir } from '../../fixtures/temp-dir.js';

describe('parseState', () => {
  it('knows 50 states, DC, and five territories by code and by name', () => {
    expect(STATES).toHaveLength(56);
    expect(new Set(STATES.map(({ code }) => code)).size).toBe(56);
    for (const { code, name } of STATES) {
      expect(parseState(code.toLowerCase())).toBe(code);
      expect(parseState(name)).toBe(code);
    }
  });

  it.each([
    ['OREGON', 'OR'],
    ['Tennessee', 'TN'],
    [' ut ', 'UT'],
    ['new  york', 'NY'],
    ['Virginia', 'VA'],
    ['West Virginia', 'WV'],
    ['Washington', 'WA'],
    ['Washington, DC', 'DC'],
    ['D.C.', 'DC'],
    ['Virgin Islands', 'VI'],
    ['PR', 'PR'],
    ["Hawai'i", 'HI'],
    ['Hawai\u{2BB}i', 'HI'],
    ['hawai\u{2018}i', 'HI'],
  ])('reads %j as %s', (text, code) => {
    expect(parseState(text)).toBe(code);
  });

  it.each([
    'STATE MAPPING BROKEN',
    'ILE-DE-FRANCE',
    'FM',
    '84003',
    'Utah County',
    'constructor',
    '',
    undefined,
  ])('finds no state in %j', (text) => {
    expect(parseState(text)).toBeUndefined();
  });
});

describe('the packaged polygons', () => {
  const locator = loadStateLocator();

  it.each([
    ['Look Rock Campground', 35.636905, -83.936143, 'TN'],
    ['Peaks of Otter Campground, addressed in North Carolina', 37.443147, -79.604714, 'VA'],
    ['McCoy Creek Campground, 4 km from Wyoming', 43.1849, -111.1003, 'ID'],
    ['the White House', 38.8977, -77.0365, 'DC'],
    ['Attu Island, west of the antimeridian', 52.9, 172.9, 'AK'],
    ['Adak Island, east of it', 51.78, -176.64, 'AK'],
    ['Kilauea', 19.4069, -155.2834, 'HI'],
    ['T. Stell Newman Visitor Center', 13.422416, 144.675552, 'GU'],
    ['American Memorial Park', 15.215738, 145.720418, 'MP'],
    ['National Park of American Samoa', -14.274414, -170.696947, 'AS'],
    ['El Yunque', 18.31, -65.79, 'PR'],
    ['Virgin Islands National Park', 18.3424, -64.7486, 'VI'],
  ])('place %s', (_place, lat, lon, state) => {
    expect(locator.stateAt({ lat, lon })).toBe(state);
  });

  it('take a point 5 km off the Oregon coast, but not one 30 km off', () => {
    expect(locator.stateAt({ lat: 44.6, lon: -124.13 })).toBe('OR');
    expect(locator.stateAt({ lat: 44.6, lon: -124.45 })).toBeUndefined();
  });

  it.each([
    ['Suresnes, France', 48.8719, 2.2188],
    ['Toronto', 43.8, -79.4],
    ['0,0', 0, 0],
  ])('leave out %s', (_place, lat, lon) => {
    expect(locator.stateAt({ lat, lon })).toBeUndefined();
  });

  it('are refused when the file is short of a state', () => {
    const file = join(tempDir(), 'states.json.gz');
    const states = STATES.slice(1).map(({ code }) => ({ code, rings: [[0, 0, 1, 0, 0, 1]] }));
    writeFileSync(file, gzipSync(JSON.stringify({ scale: 1, source: 'test', states })));
    expect(() => loadStateLocator(file)).toThrow();
  });
});

const KM_PER_DEGREE = 111.195;

/** A closed square ring in hundredths of a degree, delta-encoded like the packaged file. */
const square = (west: number, south: number, size: number) => [
  west * 100,
  south * 100,
  size * 100,
  0,
  0,
  size * 100,
  -size * 100,
  0,
];

const locatorOf = (...states: [code: string, ...rings: number[][]][]) =>
  new StateLocator({
    scale: 100,
    source: 'test',
    states: states.map(([code, ...rings]) => ({ code, rings })),
  } satisfies StateBoundaries);

describe('stateAt', () => {
  it('reads a ring inside a ring as a hole', () => {
    const locator = locatorOf(['MD', square(0, 0, 10), square(4, 4, 2)], ['DC', square(4, 4, 2)]);
    expect(locator.stateAt({ lat: 5, lon: 5 })).toBe('DC');
    expect(locator.stateAt({ lat: 3, lon: 5 })).toBe('MD');
  });

  it('takes a point outside every state up to 10 km away', () => {
    const locator = locatorOf(['CA', square(0, 0, 10)]);
    const east = (km: number) => ({ lat: 0.001, lon: 10 + km / KM_PER_DEGREE });
    expect(locator.stateAt(east(9.9))).toBe('CA');
    expect(locator.stateAt(east(10.1))).toBeUndefined();
  });

  it('measures east and west at the latitude of the point', () => {
    // At 60 degrees a degree of longitude is half as long, so 0.17 degrees is 9.5 km.
    const locator = locatorOf(['AK', square(0, 55, 10)]);
    expect(locator.stateAt({ lat: 60, lon: 10.17 })).toBe('AK');
    expect(locator.stateAt({ lat: 60, lon: 10.19 })).toBeUndefined();
  });

  it('takes the nearer of two states', () => {
    const locator = locatorOf(['NJ', square(0, 0, 1)], ['NY', square(1.1, 0, 1)]);
    expect(locator.stateAt({ lat: 0.5, lon: 1.04 })).toBe('NJ');
    expect(locator.stateAt({ lat: 0.5, lon: 1.06 })).toBe('NY');
  });
});

describe('locate', () => {
  /** Utah's rough place, and a state whose swap and mirror images don't overlap it. */
  const locator = locatorOf(['UT', square(-114, 37, 5)]);

  it('keeps a point that is in a state', () => {
    expect(locator.locate({ lat: 38, lon: -111 })).toEqual({
      lat: 38,
      lon: -111,
      state: 'UT',
      corrected: false,
    });
  });

  it.each([
    ['swapped', { lat: -111, lon: 38 }],
    ['without its minus sign', { lat: 38, lon: 111 }],
    ['with a minus sign on both', { lat: -38, lon: -111 }],
  ])('repairs a pair %s', (_how, point) => {
    expect(locator.locate(point)).toEqual({ lat: 38, lon: -111, state: 'UT', corrected: true });
  });

  it('changes nothing when both repairs land in a state', () => {
    const both = locatorOf(['ME', square(-70, 30, 10)], ['AK', square(30, 60, 10)]);
    expect(both.locate({ lat: 65, lon: 35 })?.state).toBe('AK');
    expect(both.locate({ lat: 35, lon: 65 })).toEqual({ lat: 35, lon: 65, corrected: false });
  });

  it('keeps a point no repair places, without a state', () => {
    expect(locator.locate({ lat: 48.8719, lon: 2.2188 })).toEqual({
      lat: 48.8719,
      lon: 2.2188,
      corrected: false,
    });
  });

  it('drops a pair that is off the globe and that no repair places', () => {
    expect(locator.locate({ lat: -111, lon: -111 })).toBeNull();
    expect(locator.locate({ lat: 95, lon: 20 })).toBeNull();
  });
});

/**
 * @fileoverview US state names and codes, and the packaged state polygons that
 * decide which state a point is in. The polygons are the Census Bureau's
 * 1:5,000,000 cartographic boundary file, 2025 vintage, written to
 * `assets/us-states.json.gz` by `scripts/build-state-boundaries.ts`.
 * @module services/directory/state-locator
 */

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { z } from '@cyanheads/mcp-ts-core';
import { foldApostrophes, joinApostrophes } from './schema.js';

/** The 50 states, DC, and the five territories with permanent residents. */
export const STATES = [
  { code: 'AK', name: 'Alaska' },
  { code: 'AL', name: 'Alabama' },
  { code: 'AR', name: 'Arkansas' },
  { code: 'AS', name: 'American Samoa' },
  { code: 'AZ', name: 'Arizona' },
  { code: 'CA', name: 'California' },
  { code: 'CO', name: 'Colorado' },
  { code: 'CT', name: 'Connecticut' },
  { code: 'DC', name: 'District of Columbia' },
  { code: 'DE', name: 'Delaware' },
  { code: 'FL', name: 'Florida' },
  { code: 'GA', name: 'Georgia' },
  { code: 'GU', name: 'Guam' },
  { code: 'HI', name: 'Hawaii' },
  { code: 'IA', name: 'Iowa' },
  { code: 'ID', name: 'Idaho' },
  { code: 'IL', name: 'Illinois' },
  { code: 'IN', name: 'Indiana' },
  { code: 'KS', name: 'Kansas' },
  { code: 'KY', name: 'Kentucky' },
  { code: 'LA', name: 'Louisiana' },
  { code: 'MA', name: 'Massachusetts' },
  { code: 'MD', name: 'Maryland' },
  { code: 'ME', name: 'Maine' },
  { code: 'MI', name: 'Michigan' },
  { code: 'MN', name: 'Minnesota' },
  { code: 'MO', name: 'Missouri' },
  { code: 'MP', name: 'Northern Mariana Islands' },
  { code: 'MS', name: 'Mississippi' },
  { code: 'MT', name: 'Montana' },
  { code: 'NC', name: 'North Carolina' },
  { code: 'ND', name: 'North Dakota' },
  { code: 'NE', name: 'Nebraska' },
  { code: 'NH', name: 'New Hampshire' },
  { code: 'NJ', name: 'New Jersey' },
  { code: 'NM', name: 'New Mexico' },
  { code: 'NV', name: 'Nevada' },
  { code: 'NY', name: 'New York' },
  { code: 'OH', name: 'Ohio' },
  { code: 'OK', name: 'Oklahoma' },
  { code: 'OR', name: 'Oregon' },
  { code: 'PA', name: 'Pennsylvania' },
  { code: 'PR', name: 'Puerto Rico' },
  { code: 'RI', name: 'Rhode Island' },
  { code: 'SC', name: 'South Carolina' },
  { code: 'SD', name: 'South Dakota' },
  { code: 'TN', name: 'Tennessee' },
  { code: 'TX', name: 'Texas' },
  { code: 'UT', name: 'Utah' },
  { code: 'VA', name: 'Virginia' },
  { code: 'VI', name: 'U.S. Virgin Islands' },
  { code: 'VT', name: 'Vermont' },
  { code: 'WA', name: 'Washington' },
  { code: 'WI', name: 'Wisconsin' },
  { code: 'WV', name: 'West Virginia' },
  { code: 'WY', name: 'Wyoming' },
] as const;
export type StateCode = (typeof STATES)[number]['code'];

/** Upper case, periods and apostrophes dropped, single spaces: `D.C.`, `Washington  dc`, and `Hawai'i` all resolve. */
const foldState = (text: string) =>
  joinApostrophes(foldApostrophes(text))
    .trim()
    .toUpperCase()
    .replaceAll('.', '')
    .replace(/\s+/g, ' ');

const STATE_BY_TEXT: ReadonlyMap<string, StateCode> = new Map<string, StateCode>([
  ...STATES.map(({ code }) => [code, code] as const),
  ...STATES.map(({ code, name }) => [foldState(name), code] as const),
  ['VIRGIN ISLANDS', 'VI'],
  ['UNITED STATES VIRGIN ISLANDS', 'VI'],
  ['WASHINGTON DC', 'DC'],
  ['WASHINGTON, DC', 'DC'],
]);

/** The two-letter code of a state or territory written as a code or a name, in any case. */
export function parseState(text: string | undefined): StateCode | undefined {
  return text === undefined ? undefined : STATE_BY_TEXT.get(foldState(text));
}

/**
 * Whether a point is within the rough bounds of the states, Hawaii and Puerto
 * Rico included. Guam, the Northern Marianas, American Samoa, and the last of the
 * Aleutians lie outside. A pair from inside that was swapped or had a sign turned
 * is never within them, and neither is one from Guam or American Samoa.
 */
export const isInStateBounds = ({ lat, lon }: Point): boolean =>
  lat >= 17 && lat <= 72 && lon >= -180 && lon <= -64;

/** The pairs a point may stand for: latitude and longitude swapped, or either one's sign turned. */
export const misreadings = ({ lat, lon }: Point): Point[] => [
  { lat: lon, lon: lat },
  { lat, lon: -lon },
  { lat: -lat, lon },
];

/**
 * The packaged polygon file. Each ring is flat `[x, y, dx, dy, …]` longitude and
 * latitude in units of `1 / scale` degree, delta-encoded after the first pair.
 */
export const StateBoundariesSchema = z.object({
  scale: z.int().positive(),
  source: z.string(),
  states: z
    .array(z.object({ code: z.string().length(2), rings: z.array(z.array(z.int())).min(1) }))
    .length(STATES.length),
});
export type StateBoundaries = z.infer<typeof StateBoundariesSchema>;

export interface Point {
  lat: number;
  lon: number;
}

/** A point with the state it was matched to. */
export interface LocatedPoint extends Point {
  /** True when the published pair was swapped or had the wrong longitude sign. */
  corrected: boolean;
  /** Absent for a point outside every state. */
  state?: string;
}

/** How far off a simplified coastline a point may sit and still belong to the state. */
const NEAREST_LIMIT_KM = 10;
const KM_PER_DEGREE = 111.195;

interface Ring {
  maxX: number;
  maxY: number;
  minX: number;
  minY: number;
  /** Longitude, latitude pairs in degrees. */
  points: Float64Array;
}

function decodeRing(deltas: number[], scale: number): Ring {
  const points = new Float64Array(deltas.length);
  const ring: Ring = {
    points,
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
  };
  let x = 0;
  let y = 0;
  for (let i = 0; i < deltas.length; i += 2) {
    x += deltas[i] as number;
    y += deltas[i + 1] as number;
    const lon = x / scale;
    const lat = y / scale;
    points[i] = lon;
    points[i + 1] = lat;
    ring.minX = Math.min(ring.minX, lon);
    ring.maxX = Math.max(ring.maxX, lon);
    ring.minY = Math.min(ring.minY, lat);
    ring.maxY = Math.max(ring.maxY, lat);
  }
  return ring;
}

/** Whether a ray cast east from the point crosses this ring an odd number of times. */
function crossesOddly(ring: Ring, lon: number, lat: number): boolean {
  const { points } = ring;
  let odd = false;
  let px = points[points.length - 2] as number;
  let py = points[points.length - 1] as number;
  for (let i = 0; i < points.length; i += 2) {
    const qx = points[i] as number;
    const qy = points[i + 1] as number;
    if (qy > lat !== py > lat && lon < ((px - qx) * (lat - qy)) / (py - qy) + qx) odd = !odd;
    px = qx;
    py = qy;
  }
  return odd;
}

/** Distance to the ring's nearest edge in km, on a plane scaled at the point's latitude. */
function distanceToRingKm(ring: Ring, lon: number, lat: number, cosLat: number): number {
  const { points } = ring;
  let best = Infinity;
  let ax = ((points[points.length - 2] as number) - lon) * cosLat;
  let ay = (points[points.length - 1] as number) - lat;
  for (let i = 0; i < points.length; i += 2) {
    const bx = ((points[i] as number) - lon) * cosLat;
    const by = (points[i + 1] as number) - lat;
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSquared = dx * dx + dy * dy;
    const t =
      lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSquared));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    ax = bx;
    ay = by;
  }
  return best * KM_PER_DEGREE;
}

/** Matches points to states against one decoded boundary set. */
export class StateLocator {
  readonly #states: { code: string; rings: Ring[] }[];

  constructor(boundaries: StateBoundaries) {
    this.#states = boundaries.states.map(({ code, rings }) => ({
      code,
      rings: rings.map((ring) => decodeRing(ring, boundaries.scale)),
    }));
  }

  /** The state containing the point, else the nearest within 10 km. */
  stateAt({ lat, lon }: Point): string | undefined {
    for (const { code, rings } of this.#states) {
      let inside = false;
      for (const ring of rings) {
        if (lat < ring.minY || lat > ring.maxY || lon < ring.minX || lon > ring.maxX) continue;
        if (crossesOddly(ring, lon, lat)) inside = !inside;
      }
      if (inside) return code;
    }
    return this.#nearest(lat, lon);
  }

  #nearest(lat: number, lon: number): string | undefined {
    const cosLat = Math.max(Math.cos((lat * Math.PI) / 180), 0.01);
    const padY = NEAREST_LIMIT_KM / KM_PER_DEGREE;
    const padX = padY / cosLat;
    let nearest: string | undefined;
    let best = NEAREST_LIMIT_KM;
    for (const { code, rings } of this.#states) {
      for (const ring of rings) {
        if (
          lat < ring.minY - padY ||
          lat > ring.maxY + padY ||
          lon < ring.minX - padX ||
          lon > ring.maxX + padX
        ) {
          continue;
        }
        const km = distanceToRingKm(ring, lon, lat, cosLat);
        if (km <= best) {
          best = km;
          nearest = code;
        }
      }
    }
    return nearest;
  }

  /**
   * Places a published point. One outside every state is retried with latitude
   * and longitude swapped and with either one's sign turned, and corrected only
   * when exactly one retry lands in a state. Null when the pair isn't a point on
   * the globe and no retry makes it one.
   */
  locate(point: Point): LocatedPoint | null {
    const valid = isOnGlobe(point);
    const state = valid ? this.stateAt(point) : undefined;
    if (state) return { ...point, state, corrected: false };
    const matches = misreadings(point).flatMap((candidate) => {
      const match = isOnGlobe(candidate) ? this.stateAt(candidate) : undefined;
      return match ? [{ ...candidate, state: match, corrected: true }] : [];
    });
    if (matches.length === 1) return matches[0] as LocatedPoint;
    return valid ? { ...point, corrected: false } : null;
  }
}

function isOnGlobe({ lat, lon }: Point): boolean {
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

/** Reads and validates the packaged polygons. Only a build needs them. */
export function loadStateLocator(
  file: URL | string = new URL('../../../assets/us-states.json.gz', import.meta.url),
): StateLocator {
  const json: unknown = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));
  return new StateLocator(StateBoundariesSchema.parse(json));
}

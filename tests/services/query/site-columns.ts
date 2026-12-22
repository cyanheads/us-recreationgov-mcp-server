/**
 * @fileoverview Builds the site columns the fit rule and the site filters read
 * from plain descriptions of made-up sites. Real sites come through the loader
 * instead; see `fit-real-sites.test.ts`.
 * @module tests/services/query/site-columns
 */

import { classifySiteType } from '@/services/directory/site-types.js';
import {
  EQUIPMENT,
  type EquipmentColumn,
  LISTED_WITHOUT_LENGTH,
  SITE_TYPES,
  type SiteColumns,
} from '@/services/directory/types.js';

export type EquipmentName = (typeof EQUIPMENT)[number]['name'];

/** One site. Whatever is left out isn't published. */
export interface SiteSpec {
  /** 1 an attribute describes the access, 2 only the flag is set. */
  accessibleBasis?: 1 | 2;
  day?: boolean;
  driveway?: number;
  electric?: boolean;
  /** `facility.rowid`; 1 by default. */
  facility?: number;
  /** Allowed equipment with its limit, null for a row without a length. Absent: no list. */
  list?: Partial<Record<EquipmentName, number | null>> | undefined;
  maxAmps?: number;
  /** Max Vehicle Length. */
  maximum?: number;
  people?: number;
  pets?: boolean;
  sewer?: boolean;
  /** Site Length. */
  siteLength?: number;
  /** RIDB's own type string; `STANDARD NONELECTRIC` by default. */
  type?: string;
  vehicles?: number;
  /** Site Access names hiking, walking, boating, or biking and not driving. */
  walkIn?: boolean;
  water?: boolean;
}

/** The names that make a list detailed, from the design's fit rule. */
const DETAILED: ReadonlySet<string> = new Set([
  'FIFTH WHEEL',
  'PICKUP CAMPER',
  'POP UP',
  'CARAVAN/CAMPER VAN',
]);

const triState = (value: boolean | undefined) => (value === undefined ? -1 : Number(value));

function listKind({ list }: SiteSpec): number {
  if (!list) return 0;
  return Object.keys(list).some((name) => DETAILED.has(name)) ? 2 : 1;
}

function limitIn({ list }: SiteSpec, name: EquipmentName): number {
  const limit = list?.[name];
  if (limit === undefined) return Number.NaN;
  return limit ?? LISTED_WITHOUT_LENGTH;
}

/** The columns of these sites, in order. */
export function siteColumns(sites: readonly SiteSpec[]): SiteColumns {
  const types = sites.map(({ type = 'STANDARD NONELECTRIC' }) => classifySiteType(type));
  const lengths = (pick: (site: SiteSpec) => number | undefined) =>
    Float64Array.from(sites, (site) => pick(site) ?? Number.NaN);
  return {
    length: sites.length,
    accessOk: Uint8Array.from(sites, ({ walkIn }) => (walkIn ? 0 : 1)),
    accessibleBasis: Uint8Array.from(sites, ({ accessibleBasis }) => accessibleBasis ?? 0),
    alsoTypes: Uint32Array.from(types, ({ also }) =>
      also.reduce((bits, type) => bits | (1 << SITE_TYPES.indexOf(type)), 0),
    ),
    drivewayFt: lengths(({ driveway }) => driveway),
    electric: Uint8Array.from(sites, ({ electric }) => Number(electric ?? false)),
    equipment: Object.fromEntries(
      EQUIPMENT.map(({ column, name }) => [
        column,
        Float64Array.from(sites, (site) => limitIn(site, name)),
      ]),
    ) as Record<EquipmentColumn, Float64Array>,
    facilityRowid: Int32Array.from(sites, ({ facility }) => facility ?? 1),
    listKind: Uint8Array.from(sites, listKind),
    maxAmps: Uint8Array.from(sites, ({ maxAmps }) => maxAmps ?? 0),
    maxPeople: Int32Array.from(sites, ({ people }) => people ?? 0),
    maxVehicleFt: lengths(({ maximum }) => maximum),
    maxVehicles: Int32Array.from(sites, ({ vehicles }) => vehicles ?? -1),
    pets: Int8Array.from(sites, ({ pets }) => triState(pets)),
    rowid: Int32Array.from(sites, (_, index) => index + 1),
    sewer: Int8Array.from(sites, ({ sewer }) => triState(sewer)),
    siteFt: lengths(({ siteLength }) => siteLength),
    siteType: Uint8Array.from(types, ({ type }) => SITE_TYPES.indexOf(type)),
    usage: Uint8Array.from(sites, ({ day }) => Number(day ?? false)),
    water: Int8Array.from(sites, ({ water }) => triState(water)),
  };
}

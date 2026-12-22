/**
 * @fileoverview The map from RIDB's campsite type strings to the server's
 * normalized site types.
 * @module services/directory/site-types
 */

import type { SiteType } from './types.js';

/** How one RIDB campsite type string is classified. */
export interface SiteTypeMapping {
  /** Further types the `site_types` filter matches. */
  also: readonly SiteType[];
  type: SiteType;
}

/** RIDB's type for sites held back from the public. They are counted and never stored. */
export const MANAGEMENT_TYPE = 'MANAGEMENT';

/** RIDB strings by normalized type, each string once. */
const GROUPS: readonly (readonly [SiteType, readonly SiteType[], readonly string[]])[] = [
  ['standard', [], ['STANDARD ELECTRIC', 'STANDARD NONELECTRIC', 'DESIGNATED CAMPSITE']],
  ['tent_only', [], ['TENT ONLY ELECTRIC', 'TENT ONLY NONELECTRIC']],
  ['rv', [], ['RV ELECTRIC', 'RV NONELECTRIC']],
  [
    'group',
    [],
    [
      'GROUP STANDARD ELECTRIC',
      'GROUP STANDARD NONELECTRIC',
      'GROUP STANDARD AREA ELECTRIC',
      'GROUP STANDARD AREA NONELECTRIC',
    ],
  ],
  ['group', ['tent_only'], ['GROUP TENT ONLY AREA NONELECTRIC']],
  ['group', ['rv'], ['GROUP RV AREA NONELECTRIC']],
  ['group', ['equestrian'], ['GROUP EQUESTRIAN']],
  ['group', ['walk_in'], ['GROUP WALK TO', 'GROUP HIKE TO']],
  ['equestrian', [], ['EQUESTRIAN ELECTRIC', 'EQUESTRIAN NONELECTRIC']],
  ['walk_in', [], ['WALK TO', 'HIKE TO']],
  ['boat_in', [], ['BOAT IN']],
  ['cabin', [], ['CABIN ELECTRIC', 'CABIN NONELECTRIC']],
  ['yurt', [], ['YURT']],
  ['lookout', [], ['LOOKOUT']],
  [
    'shelter',
    [],
    [
      'SHELTER ELECTRIC',
      'SHELTER NONELECTRIC',
      'OVERNIGHT SHELTER ELECTRIC',
      'OVERNIGHT SHELTER NONELECTRIC',
    ],
  ],
  ['mooring', [], ['MOORING', 'ANCHORAGE']],
  ['zone', [], ['ZONE']],
  ['parking', [], ['PARKING']],
  [
    'day_use',
    [],
    [
      'GROUP SHELTER ELECTRIC',
      'GROUP SHELTER NONELECTRIC',
      'PICNIC',
      'GROUP PICNIC AREA',
      'BALL FIELD',
    ],
  ],
];

/** RIDB campsite type, upper-cased, to its classification. {@link MANAGEMENT_TYPE} isn't in it. */
export const SITE_TYPE_MAP: ReadonlyMap<string, SiteTypeMapping> = new Map(
  GROUPS.flatMap(([type, also, names]) => names.map((name) => [name, { type, also }] as const)),
);

const UNMAPPED: SiteTypeMapping = { type: 'other', also: [] };

const foldRidbType = (rawType: string) => rawType.trim().toUpperCase().replace(/\s+/g, ' ');

/** Whether the export marks this site as held back from the public. */
export function isManagementType(rawType: string): boolean {
  return foldRidbType(rawType) === MANAGEMENT_TYPE;
}

/** Classifies a RIDB campsite type; `mapped` is false for a string the map doesn't hold. */
export function classifySiteType(rawType: string): SiteTypeMapping & { mapped: boolean } {
  const mapping = SITE_TYPE_MAP.get(foldRidbType(rawType));
  return mapping ? { ...mapping, mapped: true } : { ...UNMAPPED, mapped: false };
}

/** Power the type string itself names: `NONELECTRIC` contains `ELECTRIC`, so it is tested first. */
export function namedPower(rawType: string): boolean | undefined {
  const type = foldRidbType(rawType);
  if (type.includes('NONELECTRIC')) return false;
  return type.includes('ELECTRIC') ? true : undefined;
}

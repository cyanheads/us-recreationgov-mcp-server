/**
 * @fileoverview Loads campsites. Their attributes and permitted equipment are
 * separate members of about 2.5 million and 450,000 rows, so both are gathered
 * per site first and each site is written once, with its values parsed.
 * @module services/directory/campsite-loader
 */

import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import { copyString } from './csv-parser.js';
import { readTable, type TableReader } from './export-tables.js';
import { insertInto } from './insert.js';
import {
  cleanText,
  parseClearanceFt,
  parseDate,
  parseDrivewayEntry,
  parseDrivewaySurface,
  parseEquipmentLimit,
  parseFlag,
  parseHookups,
  parseLengthFt,
  parsePeople,
  parsePetsAllowed,
  parsePoint,
  parseShade,
  parseVehicleAccess,
  parseVehicles,
  parseWaterProximity,
} from './parse-values.js';
import { siteAmenity } from './site-attributes.js';
import { type Pair, SitePairs } from './site-pairs.js';
import { classifySiteType, isManagementType, namedPower } from './site-types.js';
import { isInStateBounds, type Point } from './state-locator.js';
import {
  type AccessibleBasis,
  EQUIPMENT,
  type EquipmentColumn,
  type EquipmentListKind,
  LISTED_WITHOUT_LENGTH,
  type SiteEquipment,
} from './types.js';

/** Name of a record the export publishes without one. */
export const UNNAMED = '(unnamed)';

const CAMPSITE_COLUMNS = [
  'id',
  'facility_id',
  'name',
  'loop',
  'site_type',
  'also_types',
  'raw_type',
  'usage',
  'electric',
  'max_amps',
  'amps',
  'water',
  'sewer',
  'max_people',
  'required_min_people',
  'tent_pad_length_ft',
  'tent_pad_width_ft',
  'max_vehicles',
  'v_ft',
  'd_ft',
  's_ft',
  'clearance_ft',
  'entry',
  'surface',
  'shade',
  'water_proximity',
  'accessible',
  'accessible_basis',
  'pets',
  'lat',
  'lon',
  'access_ok',
  'list_kind',
  ...EQUIPMENT.map(({ column }) => column),
  'attributes',
  'equipment',
] as const;

const EQUIPMENT_COLUMNS: ReadonlyMap<string, EquipmentColumn> = new Map(
  EQUIPMENT.map(({ name, column }) => [name, column]),
);

/** Names that only a detailed equipment vocabulary uses. */
const DETAILED_EQUIPMENT: ReadonlySet<string> = new Set([
  'FIFTH WHEEL',
  'PICKUP CAMPER',
  'POP UP',
  'CARAVAN/CAMPER VAN',
]);

/** What a facility's campsite records say about the facility. */
export interface FacilitySites {
  /** Amenity names from public sites only. */
  amenities: Set<string>;
  /** Oldest creation date, YYYY-MM-DD. */
  firstCreated: string | null;
  latSum: number;
  /** Sites with coordinates, and the sums their mean is taken from. */
  located: number;
  lonSum: number;
  /** Distinct public site and loop names. */
  siteNames: Set<string>;
}

/** What the campsite members held, for the build's checks, counts, and log. */
export interface CampsiteLoad {
  attributeRows: number;
  campsiteRows: number;
  equipmentRows: number;
  /** By facility ID, management sites included. */
  facilities: Map<string, FacilitySites>;
  managementSites: number;
  /** Rows naming a campsite the export doesn't have. */
  orphanAttributeRows: number;
  orphanEquipmentRows: number;
  /** Campsites naming a facility the export doesn't have. */
  orphanSites: number;
  /** Type strings the map doesn't hold, stored as `other`. */
  unmappedTypes: Map<string, number>;
}

/** Room for a little more than the export holds today. */
const EXPECTED_ROWS = { CampsiteAttributes: 2_600_000, PermittedEquipment: 500_000 } as const;

async function readPairs(
  read: TableReader,
  table: keyof typeof EXPECTED_ROWS,
): Promise<{ pairs: SitePairs; rows: number }> {
  const pairs = new SitePairs(EXPECTED_ROWS[table]);
  const rows = await readTable(read, table, ([siteId = '', name = '', value = '']) =>
    pairs.add(siteId, name, value),
  );
  return { pairs, rows };
}

function readEquipment(pairs: readonly Pair[]) {
  const limits = new Map<EquipmentColumn, number>();
  const listed: SiteEquipment[] = [];
  let kind: EquipmentListKind = pairs.length === 0 ? 'none' : 'coarse';
  for (const [name, maxLength] of pairs) {
    const limit = parseEquipmentLimit(maxLength);
    if (DETAILED_EQUIPMENT.has(name)) kind = 'detailed';
    const column = EQUIPMENT_COLUMNS.get(name);
    if (column) limits.set(column, limit);
    listed.push(limit === LISTED_WITHOUT_LENGTH ? { name } : { name, max_length_ft: limit });
  }
  return { kind, limits, listed };
}

function accessibleBasis(attributes: Map<string, string>, flag: boolean): AccessibleBasis | null {
  if (attributes.has('Accessibility') || attributes.has('Accessible Occupant Message')) {
    return 'attribute';
  }
  return flag ? 'flag_only' : null;
}

/**
 * Reads the three campsite members and writes `campsite` and `attribute`.
 *
 * @param hasFacility - Whether the export holds this facility ID.
 * @param repairPoint - Corrects a pair outside the rough bounds of the states when it was
 *   swapped or lost a sign; null when it isn't on the globe either way.
 * @param onRepeats - Gets the IDs of campsites left out for repeating an earlier one's.
 */
export async function loadCampsites(
  read: TableReader,
  db: SqliteHandle,
  hasFacility: (facilityId: string) => boolean,
  repairPoint: (point: Point) => Point | null,
  onRepeats: (ids: readonly string[]) => void,
): Promise<CampsiteLoad> {
  const attributes = await readPairs(read, 'CampsiteAttributes');
  const equipment = await readPairs(read, 'PermittedEquipment');
  const insert = insertInto(db, 'campsite', CAMPSITE_COLUMNS);
  const attributeSites = new Map<string, number>();
  const facilities = new Map<string, FacilitySites>();
  const unmappedTypes = new Map<string, number>();
  let managementSites = 0;
  let orphanSites = 0;

  const campsiteRows = await readTable(
    read,
    'Campsites',
    (row) => {
      const [id = '', facilityId = '', name, rawType = '', use, loop, flag, lat, lon, created] =
        row;
      // Taken before any early return: what remains at the end belongs to no campsite.
      const attributePairs = attributes.pairs.take(id);
      const equipmentPairs = equipment.pairs.take(id);
      if (!hasFacility(facilityId)) {
        orphanSites++;
        return;
      }
      const published = parsePoint(lat, lon);
      // Testing all 133,000 sites against the state polygons would add seconds to a build.
      const point = published && (isInStateBounds(published) ? published : repairPoint(published));
      const sites = noteSite(facilities, facilityId, point, parseDate(created));
      if (isManagementType(rawType)) {
        managementSites++;
        return;
      }

      // RIDB lists no name for one attribute ID, so nothing says what those values are about.
      const values = new Map(
        attributePairs.filter(([name, value]) => name.trim() !== '' && value.trim() !== ''),
      );
      const siteName = cleanText(name);
      const siteLoop = cleanText(loop);
      addSiteName(sites.siteNames, siteName);
      addSiteName(sites.siteNames, siteLoop);
      for (const [attribute, value] of values) {
        attributeSites.set(attribute, (attributeSites.get(attribute) ?? 0) + 1);
        const amenity = siteAmenity(attribute, value);
        if (amenity) sites.amenities.add(amenity);
      }
      const type = classifySiteType(rawType);
      if (!type.mapped) unmappedTypes.set(rawType, (unmappedTypes.get(rawType) ?? 0) + 1);
      const hookups = parseHookups({
        electricity: values.get('Electricity Hookup'),
        full: values.get('Full Hookup'),
        sewer: values.get('Sewer Hookup'),
        water: values.get('Water Hookup'),
      });
      // The type string decides; amps decide only where it names neither.
      const electric = namedPower(rawType) ?? hookups.amps.length > 0;
      const amps = electric ? hookups.amps : [];
      const basis = accessibleBasis(values, parseFlag(flag));
      const { kind, limits, listed } = readEquipment(equipmentPairs);

      insert([
        id,
        facilityId,
        siteName ?? UNNAMED,
        siteLoop,
        type.type,
        JSON.stringify(type.also),
        rawType.trim(),
        /^day/i.test(use?.trim() ?? '') ? 'day' : 'overnight',
        electric,
        amps.at(-1) ?? null,
        JSON.stringify(amps),
        hookups.water,
        hookups.sewer,
        parsePeople(values.get('Max Num of People')),
        parsePeople(values.get('Min Num of People')),
        parseLengthFt(values.get('Tent Pad Length')),
        parseLengthFt(values.get('Tent Pad Width')),
        parseVehicles(values.get('Max Num of Vehicles')),
        parseLengthFt(values.get('Max Vehicle Length')),
        parseLengthFt(values.get('Driveway Length')),
        parseLengthFt(values.get('Site Length')),
        parseClearanceFt(values.get('Site Height/Overhead Clearance')),
        parseDrivewayEntry(values.get('Driveway Entry')),
        parseDrivewaySurface(values.get('Driveway Surface')),
        parseShade(values.get('Shade')),
        JSON.stringify(parseWaterProximity(values.get('Proximity to Water'))),
        basis !== null,
        basis,
        parsePetsAllowed(values.get('Pets Allowed')),
        point?.lat ?? null,
        point?.lon ?? null,
        parseVehicleAccess(values.get('Site Access')),
        kind,
        ...EQUIPMENT.map(({ column }) => limits.get(column) ?? null),
        JSON.stringify(Object.fromEntries(values)),
        JSON.stringify(listed),
      ]);
    },
    onRepeats,
  );

  const insertAttribute = insertInto(db, 'attribute', ['name', 'site_count']);
  for (const entry of attributeSites) insertAttribute(entry);
  return {
    attributeRows: attributes.rows,
    campsiteRows,
    equipmentRows: equipment.rows,
    facilities,
    managementSites,
    orphanAttributeRows: attributes.pairs.remaining,
    orphanEquipmentRows: equipment.pairs.remaining,
    orphanSites,
    unmappedTypes,
  };
}

/** Exclude labels made entirely of codes, site types or instructions. */
const GENERIC = new Set([
  'and',
  'area',
  'backpacking',
  'cabin',
  'camp',
  'campground',
  'camping',
  'campsite',
  'campsites',
  'day',
  'double',
  'electric',
  'group',
  'groupsite',
  'grp',
  'hike',
  'host',
  'loop',
  'lower',
  'main',
  'management',
  'multi',
  'none',
  'nonelectric',
  'only',
  'pavilion',
  'pay',
  'picnic',
  'scan',
  'scanpay',
  'shelter',
  'single',
  'singles',
  'site',
  'sites',
  'standard',
  'tent',
  'unknown',
  'unnamed',
  'upper',
  'use',
  'walk',
]);

function addSiteName(names: Set<string>, raw: string | null): void {
  if (!raw) return;
  const name = raw.toLowerCase().replace(/\s+/g, ' ');
  if (names.has(name)) return;
  for (const [word] of name.matchAll(/[\p{L}\p{N}]+/gu)) {
    if (word.length >= 3 && /^\p{L}+$/u.test(word) && !GENERIC.has(word)) {
      names.add(copyString(name));
      return;
    }
  }
}

function noteSite(
  facilities: Map<string, FacilitySites>,
  facilityId: string,
  point: { lat: number; lon: number } | null,
  created: string | null,
): FacilitySites {
  let sites = facilities.get(facilityId);
  if (!sites) {
    sites = {
      amenities: new Set(),
      siteNames: new Set(),
      firstCreated: null,
      located: 0,
      latSum: 0,
      lonSum: 0,
    };
    facilities.set(copyString(facilityId), sites);
  }
  if (created && (sites.firstCreated === null || created < sites.firstCreated)) {
    sites.firstCreated = copyString(created);
  }
  if (point) {
    sites.located++;
    sites.latSum += point.lat;
    sites.lonSum += point.lon;
  }
  return sites;
}

/**
 * @fileoverview Domain types for the local Recreation.gov directory: the rows
 * read back from SQLite, the in-memory site columns, and the build and page-list
 * states. IDs are strings everywhere; 804 facility IDs aren't numeric.
 * @module services/directory/types
 */

/** The site the sitemaps and every page path belong to. */
export const SITE_URL = 'https://www.recreation.gov';

/** SQLite has no boolean. */
export type SqlBoolean = 0 | 1;

/** What a facility is, from RIDB's `FacilityTypeDescription`. */
export const FACILITY_KINDS = [
  'campground',
  'permit',
  'timed_entry',
  'ticket',
  'day_pass',
  'tree_permit',
  'venue',
  'visitor_center',
  'other',
] as const;
export type FacilityKind = (typeof FACILITY_KINDS)[number];

/**
 * Normalized campsite types; `site-types.ts` maps RIDB's strings onto them.
 * Typed columns store the index, so append new values and never reorder.
 */
export const SITE_TYPES = [
  'standard',
  'tent_only',
  'rv',
  'group',
  'equestrian',
  'walk_in',
  'boat_in',
  'cabin',
  'yurt',
  'lookout',
  'shelter',
  'mooring',
  'zone',
  'parking',
  'day_use',
  'other',
] as const;
export type SiteType = (typeof SITE_TYPES)[number];

/** Turns a set of values into bits: bit `n` stands for the `n`th of `vocabulary`. */
const bitsOver =
  <const T>(vocabulary: readonly T[]) =>
  (values: readonly T[]): number =>
    values.reduce((bits, value) => bits | (1 << vocabulary.indexOf(value)), 0);

export const siteTypeBits = bitsOver(SITE_TYPES);

export type SiteUsage = 'overnight' | 'day';

/** Where a record's `states` came from. */
export type StateSource = 'coordinates' | 'address' | 'parent_area';

/** How a facility's point was obtained when the export's own pair wasn't used as is. */
export type CoordinatesSource = 'sites' | 'corrected';

/** `attribute`: an accessibility attribute exists. `flag_only`: only `CampsiteAccessible` is true. */
export type AccessibleBasis = 'attribute' | 'flag_only';

/** `detailed` lists name fifth wheels, pickup campers, pop-ups, or camper vans; `coarse` ones don't. */
export type EquipmentListKind = 'none' | 'coarse' | 'detailed';

/** Driveway Entry. Packed columns store the position, so append new values and never reorder. */
export const DRIVEWAY_ENTRIES = ['back_in', 'pull_through', 'parallel'] as const;
export type DrivewayEntry = (typeof DRIVEWAY_ENTRIES)[number];
export const drivewayEntryBits = bitsOver(DRIVEWAY_ENTRIES);

/** Proximity to Water. Packed columns store the position, so append new values and never reorder. */
export const WATER_PROXIMITIES = [
  'lakefront',
  'riverfront',
  'oceanfront',
  'island',
  'springs',
] as const;
export type WaterProximity = (typeof WATER_PROXIMITIES)[number];
export const waterProximityBits = bitsOver(WATER_PROXIMITIES);

export type DrivewaySurface = 'paved' | 'gravel' | 'grass';
export type Shade = 'full' | 'partial' | 'yes' | 'no';

/**
 * RIDB's equipment names, exact, and the `campsite` column each fills. The
 * large-tent row really does end in a backtick.
 */
export const EQUIPMENT = [
  { name: 'Tent', column: 'eq_tent' },
  { name: 'SMALL TENT', column: 'eq_small_tent' },
  { name: 'LARGE TENT OVER 9X12`', column: 'eq_large_tent' },
  { name: 'RV', column: 'eq_rv' },
  { name: 'RV/MOTORHOME', column: 'eq_rv_motorhome' },
  { name: 'Trailer', column: 'eq_trailer' },
  { name: 'FIFTH WHEEL', column: 'eq_fifth_wheel' },
  { name: 'PICKUP CAMPER', column: 'eq_pickup_camper' },
  { name: 'POP UP', column: 'eq_pop_up' },
  { name: 'CARAVAN/CAMPER VAN', column: 'eq_camper_van' },
  { name: 'VEHICLE', column: 'eq_vehicle' },
  { name: 'CAR', column: 'eq_car' },
  { name: 'Boat', column: 'eq_boat' },
  { name: 'Horse', column: 'eq_horse' },
  { name: 'Hammock', column: 'eq_hammock' },
] as const;
export type EquipmentColumn = (typeof EQUIPMENT)[number]['column'];

/** An equipment column's value when the row is listed but states no usable length. */
export const LISTED_WITHOUT_LENGTH = -1;

/**
 * A `facility` row. `description`, `directions`, `fees`, and `accessibility` are
 * Markdown, already escaped; every other string is upstream text as published.
 */
export interface FacilityRow {
  accessibility: string | null;
  agency: string | null;
  area_id: string | null;
  city: string | null;
  coord_source: CoordinatesSource | null;
  description: string | null;
  directions: string | null;
  email: string | null;
  /** 1 when the published address is on a consumer mail provider's domain; `email` is then null. */
  email_withheld: SqlBoolean;
  entry_count: number;
  fees: string | null;
  /** Creation date of the facility's oldest campsite record, YYYY-MM-DD. */
  first_site_created: string | null;
  id: string;
  keywords: string | null;
  kind: FacilityKind;
  last_updated: string | null;
  lat: number | null;
  lon: number | null;
  name: string;
  phone: string | null;
  raw_type: string;
  reservable: SqlBoolean;
  rowid: number;
  state_source: StateSource | null;
  /** JSON array of two-letter codes, sorted; `[]` when unknown. */
  states: string;
  stay_limit: string | null;
  tour_count: number;
}

/** An `area` row. `description`, `directions`, and `fees` are Markdown, already escaped. */
export interface AreaRow {
  agency: string | null;
  description: string | null;
  directions: string | null;
  email: string | null;
  email_withheld: SqlBoolean;
  fees: string | null;
  id: string;
  keywords: string | null;
  last_updated: string | null;
  lat: number | null;
  lon: number | null;
  name: string;
  phone: string | null;
  rowid: number;
  state_source: StateSource | null;
  /** JSON array of two-letter codes, sorted; `[]` when unknown. */
  states: string;
  stay_limit: string | null;
}

/** One entry of a campsite's `equipment` JSON. */
export interface SiteEquipment {
  max_length_ft?: number;
  name: string;
}

/**
 * A `campsite` row. Management sites aren't stored. Each `eq_*` column is null
 * when the equipment isn't listed, {@link LISTED_WITHOUT_LENGTH} when it is
 * listed without a usable length, and the limit in feet otherwise.
 */
export type CampsiteRow = Record<EquipmentColumn, number | null> & {
  /** 0 when Site Access says hike, walk, boat, or bike in without drive in. */
  access_ok: SqlBoolean;
  accessible: SqlBoolean;
  accessible_basis: AccessibleBasis | null;
  /** JSON array of the further {@link SiteType}s this site also matches. */
  also_types: string;
  /** JSON array of amperages, ascending; `[]` when none is stated or the site isn't electric. */
  amps: string;
  /** JSON object of attribute name to raw value. */
  attributes: string;
  clearance_ft: number | null;
  /** Driveway Length. */
  d_ft: number | null;
  electric: SqlBoolean;
  entry: DrivewayEntry | null;
  /** JSON array of {@link SiteEquipment}. */
  equipment: string;
  facility_id: string;
  id: string;
  lat: number | null;
  list_kind: EquipmentListKind;
  lon: number | null;
  loop: string | null;
  max_amps: number | null;
  max_people: number | null;
  max_vehicles: number | null;
  name: string;
  pets: SqlBoolean | null;
  raw_type: string;
  required_min_people: number | null;
  rowid: number;
  /** Site Length. */
  s_ft: number | null;
  sewer: SqlBoolean | null;
  shade: Shade | null;
  site_type: SiteType;
  surface: DrivewaySurface | null;
  tent_pad_length_ft: number | null;
  tent_pad_width_ft: number | null;
  usage: SiteUsage;
  /** Max Vehicle Length. */
  v_ft: number | null;
  water: SqlBoolean | null;
  /** JSON array of {@link WaterProximity}; `[]` when none is stated. */
  water_proximity: string;
};

/**
 * A `permit_entry` row. `description`, `important_information`, `directions`,
 * and `parking` are Markdown, already escaped.
 */
export interface PermitEntryRow {
  description: string | null;
  directions: string | null;
  district: string | null;
  facility_id: string;
  id: string;
  important_information: string | null;
  lat: number | null;
  lon: number | null;
  name: string;
  parking: string | null;
  rowid: number;
  town: string | null;
  type: string;
  zone: string | null;
}

/**
 * A `tour` row. `description`, `important_information`, `amenities`,
 * `directions`, `hours_text`, and `accessibility_text` are Markdown, already
 * escaped.
 */
export interface TourRow {
  accessibility_text: string | null;
  /** 1 when RIDB marks the tour accessible; 0 means not marked. */
  accessible: SqlBoolean;
  amenities: string | null;
  description: string | null;
  directions: string | null;
  distance_miles: number | null;
  duration_minutes: number | null;
  effort: TourEffort | null;
  effort_text: string | null;
  facility_id: string;
  hours_text: string | null;
  id: string;
  important_information: string | null;
  name: string;
  rowid: number;
  steps: number | null;
  type: string;
}

export const TOUR_EFFORTS = ['easy', 'moderate', 'strenuous'] as const;
export type TourEffort = (typeof TOUR_EFFORTS)[number];

/** An `address` row of a facility or an area; the two ID sets don't overlap. */
export interface AddressRow {
  city: string | null;
  country: string | null;
  entity_id: string;
  postal_code: string | null;
  /** Two-letter code when the published value names a state, else null. */
  state: string | null;
  street: string | null;
  type: string;
}

/** A `link` row of a facility or an area, `http(s)` only. */
export interface LinkRow {
  entity_id: string;
  title: string | null;
  type: string | null;
  url: string;
}

/** An `activity` row, with the number of facilities and areas tagged with it. */
export interface ActivityRow {
  area_count: number;
  facility_count: number;
  id: string;
  name: string;
}

/** An `agency` row. `abbreviation` is what `facility.agency` and `area.agency` hold. */
export interface AgencyRow {
  abbreviation: string;
  area_count: number;
  facility_count: number;
  name: string;
}

/** An `attribute` row: a campsite attribute's name and how many stored sites state it. */
export interface AttributeRow {
  name: string;
  site_count: number;
}

/** What one generation holds and what the loader left out, for `coverage`. */
export interface DirectoryCounts {
  areas: number;
  campgrounds: number;
  campgroundsWithoutCoordinates: number;
  campgroundsWithoutSites: number;
  /** Every campsite in the export, management sites included. */
  campsites: number;
  entriesWithoutFacility: number;
  facilities: number;
  facilitiesWithoutAgency: number;
  facilitiesWithoutState: number;
  managementSites: number;
  permitEntries: number;
  tours: number;
}

/** Rows read per export member, compared between generations to catch a truncated export. */
export type MemberRowCounts = Record<string, number>;

/**
 * The columns the site filters and the fit rule read, one element per stored
 * campsite. Lengths are feet, `NaN` when not stated. `equipment` holds `NaN`
 * for not listed and {@link LISTED_WITHOUT_LENGTH} for listed without a length.
 */
export interface SiteColumns {
  /** 0 not marked, 1 `attribute`, 2 `flag_only`. */
  readonly accessibleBasis: Uint8Array;
  /** Site Access: 0 when it says hike, walk, boat, or bike in without drive in. */
  readonly accessOk: Uint8Array;
  /** Bit `n` set when the site also matches `SITE_TYPES[n]`. */
  readonly alsoTypes: Uint32Array;
  /** Bit `n` set for `DRIVEWAY_ENTRIES[n]`; 0 when not stated. */
  readonly drivewayEntry: Uint8Array;
  /** Driveway Length. */
  readonly drivewayFt: Float64Array;
  readonly electric: Uint8Array;
  readonly equipment: Readonly<Record<EquipmentColumn, Float64Array>>;
  /** `facility.rowid`. */
  readonly facilityRowid: Int32Array;
  readonly length: number;
  /** 0 `none`, 1 `coarse`, 2 `detailed`. */
  readonly listKind: Uint8Array;
  /** 0 when not stated. */
  readonly maxAmps: Uint8Array;
  /** 0 when not stated. */
  readonly maxPeople: Int32Array;
  /** Max Vehicle Length. */
  readonly maxVehicleFt: Float64Array;
  /** -1 when not stated; 0 is a published value. */
  readonly maxVehicles: Int32Array;
  /** 1 yes, 0 no, -1 not stated. */
  readonly pets: Int8Array;
  /** 0 when the site states no positive minimum. */
  readonly requiredMinPeople: Int32Array;
  /** `campsite.rowid`. */
  readonly rowid: Int32Array;
  /** 1 yes, 0 no, -1 not stated. */
  readonly sewer: Int8Array;
  /** Site Length. */
  readonly siteFt: Float64Array;
  /** Index into `SITE_TYPES`. */
  readonly siteType: Uint8Array;
  readonly tentPadLengthFt: Float64Array;
  readonly tentPadWidthFt: Float64Array;
  /** 0 overnight, 1 day. */
  readonly usage: Uint8Array;
  /** 1 yes, 0 no, -1 not stated. */
  readonly water: Int8Array;
  /** Bit `n` set when the site states `WATER_PROXIMITIES[n]`; 0 when it states none. */
  readonly waterProximity: Uint8Array;
}

/** The three ID sets the sitemaps cover. They overlap by value, so each is looked up apart. */
export type ListedKind = 'facility' | 'area' | 'tour';

/**
 * Whether a record has a Recreation.gov page. `unknown` until every file the
 * sitemap index names has been read once; only then does absence mean unlisted.
 */
export type ListedState =
  | { state: 'listed' /** Site-relative, as the sitemap gives it. */; path: string }
  | { state: 'unlisted' }
  | { state: 'unknown' };

export type BuildPhase = 'downloading' | 'loading' | 'indexing';

/** Progress and outcome of directory builds, readable before any directory exists. */
export interface BuildStatus {
  bytesDone?: number;
  bytesTotal?: number;
  /** Set once a directory exists. */
  directory?: {
    counts: DirectoryCounts;
    /** YYYY-MM-DD. */
    exportDate: string;
    /** Oldest date among the page lists in use, YYYY-MM-DD. */
    sitemapDate?: string;
    sitemapFilesExpected?: number;
    sitemapFilesRead: number;
  };
  lastError?: string;
  /** ISO 8601, set after a failed attempt until the next one starts. */
  nextAttemptAt?: string;
  phase?: BuildPhase;
  /**
   * `building`: no directory yet. `refreshing`: one is serving while the next is
   * built. `ready`: serving, possibly with a `lastError` from the last refresh.
   * `failed`: no directory, and the last attempt failed or the folder can't be
   * written. `off`: no directory, automatic building is disabled, and nothing is
   * running.
   */
  state: 'building' | 'ready' | 'refreshing' | 'failed' | 'off';
}

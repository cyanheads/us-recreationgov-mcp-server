/**
 * @fileoverview The fit rule: whether a campsite's published numbers admit a
 * rig. A wrong yes leaves someone with a trailer that doesn't fit, so a yes
 * needs a published limit that admits the rig, and everything unsettled is
 * unknown. The numbered steps are those of "Fit rule" in `docs/design.md`.
 * @module services/query/fit
 */

import {
  type EquipmentColumn,
  LISTED_WITHOUT_LENGTH,
  SITE_TYPES,
  type SiteColumns,
  type SiteType,
  siteTypeBits,
} from '@/services/directory/types.js';
import { withArticle } from './phrasing.js';

export const RIG_TYPES = [
  'tent',
  'van',
  'truck_camper',
  'popup',
  'trailer',
  'fifth_wheel',
  'motorhome',
] as const;
export type RigType = (typeof RIG_TYPES)[number];
type VehicleRigType = Exclude<RigType, 'tent'>;

/** Verdicts, best first. */
export const FITS = ['yes', 'unknown', 'no'] as const;
export type Fit = (typeof FITS)[number];

/** A rig with wheels. Lengths are feet. */
export interface VehicleRig {
  /** Bumper to bumper with everything hitched. */
  combinedFt?: number;
  /** The rig alone. */
  lengthFt: number;
  type: VehicleRigType;
}

/** What the camper sleeps in. Only a tent needs no length. */
export type Rig = VehicleRig | { lengthFt?: number; type: 'tent' };

/** The columns the rule reads. */
export type FitColumns = Pick<
  SiteColumns,
  | 'accessOk'
  | 'alsoTypes'
  | 'drivewayFt'
  | 'equipment'
  | 'listKind'
  | 'maxVehicleFt'
  | 'maxVehicles'
  | 'siteFt'
  | 'siteType'
  | 'tentPadLengthFt'
  | 'tentPadWidthFt'
>;

/** Each way the rule can end, with the verdict it means. */
const VERDICTS = {
  combined_exceeds_equipment_limit: 'unknown',
  combined_exceeds_maximum: 'no',
  combined_exceeds_mixed_maximum: 'unknown',
  combined_within_driveway: 'yes',
  combined_within_equipment_limit: 'yes',
  combined_within_maximum: 'yes',
  equipment_not_listed: 'no',
  exceeds_equipment_limit: 'no',
  exceeds_maximum: 'no',
  exceeds_parking: 'unknown',
  maximum_counts_tow_vehicle: 'unknown',
  maximum_leaves_towing_room: 'yes',
  no_equipment_list: 'unknown',
  no_length_limit: 'unknown',
  no_vehicle_access: 'unknown',
  no_vehicles_allowed: 'unknown',
  only_related_equipment_listed: 'unknown',
  site_type_excludes: 'no',
  small_tent_exceeded: 'no',
  small_tent_length_unknown: 'unknown',
  small_tent_within: 'yes',
  tent_listed: 'yes',
  tent_only_site: 'yes',
  tent_pad_exceeded: 'unknown',
  within_equipment_limit: 'yes',
  within_maximum: 'yes',
} as const satisfies Record<string, Fit>;

/** The step that decided; {@link fitOf} gives its verdict and {@link describeFit} its sentence. */
export type FitReason = keyof typeof VERDICTS;

export const fitOf = (reason: FitReason): Fit => VERDICTS[reason];

/** A maximum this far above the rig's own limit counts the tow vehicle: the shortest usual one. */
const TOW_VEHICLE_FT = 14;
/** What a lone maximum must leave beyond a towed rig: the longest factory pickup and the hitch. */
const TOWING_ROOM_FT = 25;
/** The largest tent for a site that lists only `SMALL TENT`. */
const SMALL_TENT_FT = 12;

/** `SiteColumns.listKind`. */
const NO_LIST = 0;
const DETAILED_LIST = 2;

const NO_RIG_TYPES = siteTypeBits([
  'tent_only',
  'walk_in',
  'boat_in',
  'mooring',
  'cabin',
  'yurt',
  'lookout',
]);
const NO_TENT_TYPES = siteTypeBits(['cabin', 'yurt', 'lookout', 'mooring']);
const TENT_ONLY_TYPES = siteTypeBits(['tent_only']);

/** Whether a site is of, or also matches, one of the types in `types`, as {@link siteTypeBits}. */
export const isOfType = (
  sites: Pick<FitColumns, 'alsoTypes' | 'siteType'>,
  index: number,
  types: number,
) =>
  (((1 << (sites.siteType[index] as number)) | (sites.alsoTypes[index] as number)) & types) !== 0;

const RV_ROWS = ['eq_rv', 'eq_rv_motorhome'] as const satisfies EquipmentColumn[];
const VEHICLE_ROWS = ['eq_vehicle', 'eq_car'] as const satisfies EquipmentColumn[];

/** Which equipment rows speak for a rig. */
interface RigRows {
  /** The coarse vocabulary's row for it. */
  fallback: readonly EquipmentColumn[];
  own: readonly EquipmentColumn[];
  /** Rows that leave the answer open when neither of the others is listed. */
  related: readonly EquipmentColumn[];
  /** On a detailed list, an RV row without a trailer row is a deliberate omission. */
  relatedOnCoarseListOnly: boolean;
  towed: boolean;
}

const TOWED = { related: RV_ROWS, relatedOnCoarseListOnly: true, towed: true };
const DRIVEN = { related: VEHICLE_ROWS, relatedOnCoarseListOnly: false, towed: false };

const RIG_ROWS: Record<VehicleRigType, RigRows> = {
  motorhome: { ...DRIVEN, own: RV_ROWS, fallback: [], related: [] },
  trailer: { ...TOWED, own: ['eq_trailer'], fallback: [] },
  fifth_wheel: { ...TOWED, own: ['eq_fifth_wheel'], fallback: ['eq_trailer'] },
  popup: { ...TOWED, own: ['eq_pop_up'], fallback: ['eq_trailer'] },
  truck_camper: { ...DRIVEN, own: ['eq_pickup_camper'], fallback: RV_ROWS },
  van: { ...DRIVEN, own: ['eq_camper_van'], fallback: RV_ROWS },
};

/** Whether a rig is pulled by another vehicle, so that its length leaves the truck out. */
export const isTowed = (rig: Rig): rig is VehicleRig =>
  rig.type !== 'tent' && RIG_ROWS[rig.type].towed;

/**
 * The limit a group of rows states: `NaN` when none is listed,
 * {@link LISTED_WITHOUT_LENGTH} when a listed one gives no length, else the longest.
 */
function rowLimit(sites: FitColumns, index: number, rows: readonly EquipmentColumn[]): number {
  let limit = Number.NaN;
  for (const row of rows) {
    const value = sites.equipment[row][index] as number;
    if (value === LISTED_WITHOUT_LENGTH) return value;
    if (value > limit || Number.isNaN(limit)) limit = value;
  }
  return limit;
}

/** What a site's equipment list says about a rig. */
export interface EquipmentEntry {
  /** The group of rows `limitFt` comes from. */
  limitFrom: 'fallback' | 'own' | 'related';
  /** The limit that applies to the rig in feet, `NaN` when not stated. */
  limitFt: number;
  /** `unsettled`: only rows near the rig's are listed, which neither admit it nor rule it out. */
  status: 'absent' | 'listed' | 'unsettled';
}

const ABSENT: EquipmentEntry = { status: 'absent', limitFt: Number.NaN, limitFrom: 'own' };

const statedLimit = (limit: number) => (limit === LISTED_WITHOUT_LENGTH ? Number.NaN : limit);

/** Finds the equipment row that speaks for a rig at one site. */
export function equipmentFor(
  sites: FitColumns,
  index: number,
  type: VehicleRigType,
): EquipmentEntry {
  const rows = RIG_ROWS[type];
  const own = rowLimit(sites, index, rows.own);
  const fallback = rowLimit(sites, index, rows.fallback);
  if (!Number.isNaN(own)) {
    return own === LISTED_WITHOUT_LENGTH && fallback > 0
      ? { status: 'listed', limitFt: fallback, limitFrom: 'fallback' }
      : { status: 'listed', limitFt: statedLimit(own), limitFrom: 'own' };
  }
  const isDetailed = sites.listKind[index] === DETAILED_LIST;
  if (!Number.isNaN(fallback)) {
    return {
      status: isDetailed ? 'unsettled' : 'listed',
      limitFt: statedLimit(fallback),
      limitFrom: 'fallback',
    };
  }
  if (isDetailed && rows.relatedOnCoarseListOnly) return ABSENT;
  const related = rowLimit(sites, index, rows.related);
  return Number.isNaN(related)
    ? ABSENT
    : { status: 'unsettled', limitFt: statedLimit(related), limitFrom: 'related' };
}

/**
 * The equipment limit a site states for a rig, `NaN` when it states none. Where
 * its list leaves the rig out, the limit found is another kind of equipment's: it
 * can rule the rig out, and is never the rig's own.
 */
export function statedLimitFt(sites: FitColumns, index: number, type: VehicleRigType): number {
  const { limitFt, status } = equipmentFor(sites, index, type);
  return status === 'unsettled' ? Number.NaN : limitFt;
}

/** Whether a site has an equipment list that rules a rig out, at any length. One without a list doesn't. */
export const isLeftOut = (sites: FitColumns, index: number, type: VehicleRigType): boolean =>
  sites.listKind[index] !== NO_LIST && equipmentFor(sites, index, type).status === 'absent';

/** The driveway's length, or the site's when no driveway length is stated; `NaN` when neither is. */
function parkingFt(sites: FitColumns, index: number): number {
  const driveway = sites.drivewayFt[index] as number;
  return Number.isNaN(driveway) ? (sites.siteFt[index] as number) : driveway;
}

/**
 * Judges one site for one rig by its published numbers, and says which step
 * decided. The first match wins. Every comparison with an unstated length is
 * false, since those are `NaN`.
 */
export function evaluateFit(sites: FitColumns, index: number, rig: Rig): FitReason {
  if (rig.type === 'tent') return evaluateTent(sites, index, rig.lengthFt);
  const { combinedFt, lengthFt } = rig;
  const maximum = sites.maxVehicleFt[index] as number;
  // 1
  if (isOfType(sites, index, NO_RIG_TYPES)) return 'site_type_excludes';
  // 2
  if (lengthFt > maximum) return 'exceeds_maximum';
  // 3
  if (sites.listKind[index] === NO_LIST) return 'no_equipment_list';
  // 4
  const { limitFt, status } = equipmentFor(sites, index, rig.type);
  if (status === 'absent') return 'equipment_not_listed';
  // 5
  if (lengthFt > limitFt) return 'exceeds_equipment_limit';
  // 6: a maximum near the rig's own limit may be the rig's alone, and then says nothing about the whole.
  const hasLimit = !Number.isNaN(limitFt);
  if (
    combinedFt !== undefined &&
    combinedFt > maximum &&
    (!hasLimit || maximum >= limitFt + TOW_VEHICLE_FT)
  ) {
    return 'combined_exceeds_maximum';
  }
  // 7
  if (status === 'unsettled') return 'only_related_equipment_listed';
  // 8
  if (sites.accessOk[index] === 0) return 'no_vehicle_access';
  if (sites.maxVehicles[index] === 0) return 'no_vehicles_allowed';
  // 9
  if (parkingFt(sites, index) < (combinedFt ?? lengthFt)) return 'exceeds_parking';
  // 10
  const hasMaximum = !Number.isNaN(maximum);
  if (!hasLimit && !hasMaximum) return 'no_length_limit';
  // 11
  if (combinedFt !== undefined) {
    if (hasMaximum) {
      return combinedFt <= maximum ? 'combined_within_maximum' : 'combined_exceeds_mixed_maximum';
    }
    if (combinedFt <= limitFt) return 'combined_within_equipment_limit';
    return combinedFt <= (sites.drivewayFt[index] as number)
      ? 'combined_within_driveway'
      : 'combined_exceeds_equipment_limit';
  }
  // 12
  if (!hasLimit && isTowed(rig)) {
    return maximum >= lengthFt + TOWING_ROOM_FT
      ? 'maximum_leaves_towing_room'
      : 'maximum_counts_tow_vehicle';
  }
  // 13
  return hasLimit ? 'within_equipment_limit' : 'within_maximum';
}

function evaluateTent(sites: FitColumns, index: number, lengthFt: number | undefined): FitReason {
  const permission = tentPermission(sites, index, lengthFt);
  if (lengthFt === undefined || fitOf(permission) !== 'yes') return permission;
  // Either missing dimension leaves the pad inconclusive. There may also be room off the pad.
  return lengthFt > (sites.tentPadLengthFt[index] as number) &&
    lengthFt > (sites.tentPadWidthFt[index] as number)
    ? 'tent_pad_exceeded'
    : permission;
}

/** A tent's `MaxLength` is ignored: it repeats the maximum vehicle length, so it isn't a tent size. */
function tentPermission(sites: FitColumns, index: number, lengthFt: number | undefined): FitReason {
  if (isOfType(sites, index, NO_TENT_TYPES)) return 'site_type_excludes';
  if (sites.listKind[index] === NO_LIST) {
    return isOfType(sites, index, TENT_ONLY_TYPES) ? 'tent_only_site' : 'no_equipment_list';
  }
  const isListed = (row: EquipmentColumn) => !Number.isNaN(sites.equipment[row][index] as number);
  if (isListed('eq_tent') || isListed('eq_large_tent')) return 'tent_listed';
  if (!isListed('eq_small_tent')) return 'equipment_not_listed';
  if (lengthFt === undefined) return 'small_tent_length_unknown';
  return lengthFt <= SMALL_TENT_FT ? 'small_tent_within' : 'small_tent_exceeded';
}

/** The rig in a sentence, singular and plural. */
export const RIG_NAMES: Record<RigType, { one: string; many: string }> = {
  tent: { one: 'tent', many: 'tents' },
  van: { one: 'camper van', many: 'camper vans' },
  truck_camper: { one: 'truck camper', many: 'truck campers' },
  popup: { one: 'pop-up', many: 'pop-ups' },
  trailer: { one: 'trailer', many: 'trailers' },
  fifth_wheel: { one: 'fifth wheel', many: 'fifth wheels' },
  motorhome: { one: 'motorhome', many: 'motorhomes' },
};

/** `30 ft trailer`; a tent without a length is just `tent`. */
export const nameRig = ({ lengthFt, type }: Pick<Rig, 'lengthFt' | 'type'>) =>
  [...(lengthFt === undefined ? [] : [`${lengthFt} ft`]), RIG_NAMES[type].one].join(' ');

const SITE_WITHOUT_RIGS: Partial<Record<SiteType, string>> = {
  tent_only: 'The site is for tents only.',
  walk_in: 'People walk in to this site; vehicles stay behind.',
  boat_in: 'The site is reached by boat.',
  mooring: 'The site is a mooring for a boat.',
  cabin: 'The site is a cabin, not a space for a rig or tent.',
  yurt: 'The site is a yurt, not a space for a rig or tent.',
  lookout: 'The site is a lookout, not a space for a rig or tent.',
};

/** What the rows behind a limit are called: a fifth wheel's limit can come from the trailer row. */
export function limitedRigs(type: VehicleRigType, limitFrom: EquipmentEntry['limitFrom']): string {
  if (limitFrom === 'own') return RIG_NAMES[type].many;
  if (limitFrom === 'fallback') return RIG_ROWS[type].towed ? 'trailers' : 'RVs';
  return RIG_ROWS[type].towed ? 'RVs' : 'vehicles';
}

/** One sentence naming the published number or rule that decided. */
export function describeFit(
  sites: FitColumns,
  index: number,
  rig: Rig,
  reason: FitReason = evaluateFit(sites, index, rig),
): string {
  const maximum = `${sites.maxVehicleFt[index]} ft maximum vehicle length`;
  const length = nameRig(rig);
  const rigs = RIG_NAMES[rig.type].many;
  switch (reason) {
    case 'site_type_excludes': {
      const own = SITE_TYPES[sites.siteType[index] as number] as SiteType;
      const also = SITE_TYPES.find((_, bit) => ((sites.alsoTypes[index] as number) >> bit) & 1);
      return SITE_WITHOUT_RIGS[own] ?? SITE_WITHOUT_RIGS[also as SiteType] ?? `Not for ${rigs}.`;
    }
    case 'no_equipment_list':
      return 'The site publishes no list of allowed equipment.';
    case 'equipment_not_listed':
      return `The site lists the equipment it allows, and ${rigs} aren't on the list.`;
    case 'tent_only_site':
      return 'The site is for tents only.';
    case 'tent_listed':
      return 'The site lists tents.';
    case 'tent_pad_exceeded':
      return `The ${length} is longer than either side of the ${sites.tentPadLengthFt[index]} × ${sites.tentPadWidthFt[index]} ft tent pad.`;
    case 'small_tent_length_unknown':
      return `The site lists only small tents, up to about ${SMALL_TENT_FT} ft.`;
    case 'small_tent_within':
      return `The site lists only small tents, and ${withArticle(length)} counts as one.`;
    case 'small_tent_exceeded':
      return `The site lists only small tents, and ${withArticle(length)} is over ${SMALL_TENT_FT} ft.`;
    case 'exceeds_maximum':
      return `The ${length} is longer than the site's ${maximum}.`;
    case 'no_vehicle_access':
      return 'The site says people hike, walk, boat, or bike in, and not that they drive in.';
    case 'no_vehicles_allowed':
      return 'The site allows 0 vehicles.';
    case 'maximum_leaves_towing_room':
      return `The site's ${maximum} leaves at least ${TOWING_ROOM_FT} ft beyond the ${length} for a tow vehicle and hitch.`;
    case 'maximum_counts_tow_vehicle':
      return `The only published limit is ${withArticle(maximum)}, which counts the trailer and tow vehicle together.`;
    case 'within_maximum':
      return `The ${length} is within the site's ${maximum}.`;
    case 'exceeds_parking':
    case 'no_length_limit': {
      const isDriveway = !Number.isNaN(sites.drivewayFt[index] as number);
      const parking = `${isDriveway ? 'driveway' : 'site'} is ${parkingFt(sites, index)} ft`;
      if (reason === 'exceeds_parking') {
        const isOverMaximum =
          'combinedFt' in rig && (rig.combinedFt as number) > (sites.maxVehicleFt[index] as number);
        const limits = isOverMaximum
          ? `and the site's ${maximum} is too, though that may be for the ${RIG_NAMES[rig.type].one} alone`
          : 'though no published limit rules it out';
        return `The ${parking} long, shorter than the ${describeWhole(rig)}, ${limits}.`;
      }
      return Number.isNaN(parkingFt(sites, index))
        ? 'The site publishes no length limit.'
        : `The site publishes no length limit; its ${parking} long, which alone is no promise.`;
    }
    default:
      return describeListedFit(sites, index, rig as VehicleRig, reason);
  }
}

/** The length that has to park: the combination when given, else the rig. */
function describeWhole(rig: Rig): string {
  const combinedFt = 'combinedFt' in rig ? rig.combinedFt : undefined;
  return combinedFt === undefined ? nameRig(rig) : `${combinedFt} ft combination`;
}

type ListedFitReason =
  | 'combined_exceeds_equipment_limit'
  | 'combined_exceeds_maximum'
  | 'combined_exceeds_mixed_maximum'
  | 'combined_within_driveway'
  | 'combined_within_equipment_limit'
  | 'combined_within_maximum'
  | 'exceeds_equipment_limit'
  | 'only_related_equipment_listed'
  | 'within_equipment_limit';

/** The sentences that name the equipment row or the combination. */
function describeListedFit(
  sites: FitColumns,
  index: number,
  rig: VehicleRig,
  reason: ListedFitReason,
): string {
  const { limitFrom, limitFt } = equipmentFor(sites, index, rig.type);
  const named = limitedRigs(rig.type, limitFrom);
  const limit = `${limitFt} ft limit for ${named}`;
  const maximum = `${sites.maxVehicleFt[index]} ft maximum vehicle length`;
  const whole = describeWhole(rig);
  const alone = nameRig(rig);
  switch (reason) {
    case 'exceeds_equipment_limit':
      return `The ${alone} is longer than the site's ${limit}.`;
    case 'within_equipment_limit':
      return `The ${alone} is within the site's ${limit}.`;
    case 'only_related_equipment_listed':
      return `The site lists ${named} but not ${RIG_NAMES[rig.type].many}, so it doesn't say whether one is allowed.`;
    case 'combined_exceeds_maximum':
      return `The ${whole} is longer than the site's ${maximum}, which counts everything hitched.`;
    case 'combined_exceeds_mixed_maximum':
      return `The ${alone} is within the site's ${limit}, but the ${whole} is longer than its ${maximum}.`;
    case 'combined_within_maximum':
      return `The ${whole} is within the site's ${maximum}.`;
    case 'combined_within_equipment_limit':
      return `The ${whole} is within the site's ${limit}.`;
    case 'combined_within_driveway':
      return `The ${alone} is within the site's ${limit}, and the ${whole} fits its ${sites.drivewayFt[index]} ft driveway.`;
    case 'combined_exceeds_equipment_limit':
      return `The ${alone} is within the site's ${limit}, but nothing published shows that the ${whole} fits.`;
    default:
      return reason satisfies never;
  }
}

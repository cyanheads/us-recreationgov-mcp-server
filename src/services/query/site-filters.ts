/**
 * @fileoverview The filters on individual campsites, shared by both campground
 * tools. They run over the generation's typed columns in process, because the
 * fit rule can't run in SQL and reading 120,000 rows blocks the server for
 * hundreds of milliseconds.
 * @module services/query/site-filters
 */

import {
  type DrivewayEntry,
  drivewayEntryBits,
  type SiteColumns,
  type SiteType,
  type SiteUsage,
  siteTypeBits,
  type WaterProximity,
  waterProximityBits,
} from '@/services/directory/types.js';
import type { AppliedFilters } from './filters.js';
import { equipmentFor, evaluateFit, type Fit, fitOf, isOfType, type Rig } from './fit.js';
import { joinNames, plural } from './phrasing.js';
import type { Noun } from './zero-hit.js';

export const HOOKUPS = ['electric', 'water', 'sewer'] as const;
export type Hookup = (typeof HOOKUPS)[number];

/** What a site has to offer. Empty lists and undefined values don't filter. */
export interface SiteCriteria {
  accessible?: boolean | undefined;
  /** Any one is enough. */
  drivewayEntries: readonly DrivewayEntry[];
  /** Every one is required. */
  hookups: readonly Hookup[];
  minAmps?: number | undefined;
  minPeople?: number | undefined;
  partySize?: number | undefined;
  petsAllowed?: boolean | undefined;
  rig?: Rig | undefined;
  /** Any one is enough. */
  siteTypes: readonly SiteType[];
  usage: SiteUsage | 'any';
  /** Any one is enough. */
  waterProximities: readonly WaterProximity[];
}

/** One filter over the columns. */
interface SiteFilter {
  /** Whether the site publishes the value at all. Absent: it always does. */
  isStated?: (index: number) => boolean;
  /** The input's name, which notices print. */
  name: string;
  passes: (index: number) => boolean;
}

/** What one site comes to. The rig is kept apart, since its verdict has three values. */
export interface SiteVerdict {
  /** Bit `n` set when the site fails the `n`th filter. Stops counting at two. */
  failed: number;
  fit: Fit | undefined;
}

const hookupColumns = (sites: SiteColumns): Record<Hookup, Int8Array | Uint8Array> => ({
  electric: sites.electric,
  water: sites.water,
  sewer: sites.sewer,
});

/** The site filters the caller set, ready to run over one generation's columns. */
export class SiteFilters {
  readonly applied: AppliedFilters = {};
  readonly rig: Rig | undefined;
  readonly #filters: SiteFilter[] = [];
  readonly #sites: SiteColumns;
  readonly #usage: number | undefined;

  constructor(sites: SiteColumns, criteria: SiteCriteria) {
    this.#sites = sites;
    this.rig = criteria.rig;
    this.#usage = criteria.usage === 'any' ? undefined : criteria.usage === 'day' ? 1 : 0;
    this.applied.usage = criteria.usage;
    this.#addHookups(criteria.hookups);
    this.#addLimits(criteria);
    this.#addTypes(criteria.siteTypes);
    this.#addPlacement(criteria);
    this.#addFlags(criteria);
    if (criteria.rig) this.applied.rig = describeRig(criteria.rig);
  }

  /** The names behind the bits of `SiteVerdict.failed`, then `rig` when one is set. */
  get names(): string[] {
    return [...this.#filters.map(({ name }) => name), ...(this.rig ? ['rig'] : [])];
  }

  /** Whether any filter but `usage` is set. */
  get isActive(): boolean {
    return this.#filters.length > 0 || this.rig !== undefined;
  }

  /** The bit a fit outside the accepted ones sets. */
  get rigBit(): number {
    return 1 << this.#filters.length;
  }

  hasUsage(index: number): boolean {
    return this.#usage === undefined || this.#sites.usage[index] === this.#usage;
  }

  /** Judges a site by every filter and the rig. */
  judge(index: number): SiteVerdict {
    let failed = 0;
    for (let bit = 0; bit < this.#filters.length; bit++) {
      if ((this.#filters[bit] as SiteFilter).passes(index)) continue;
      failed |= 1 << bit;
      // Two failures can't be mended by dropping one filter, so the rest doesn't matter.
      if ((failed & (failed - 1)) !== 0) return { failed, fit: undefined };
    }
    return { failed, fit: this.fitAt(index) };
  }

  /** The rig's verdict at a site, whatever the filters say. Undefined without a rig. */
  fitAt(index: number): Fit | undefined {
    return this.rig && fitOf(evaluateFit(this.#sites, index, this.rig));
  }

  /** Whether a site passes the `bit`th of {@link names}, whatever the others say. */
  passesAlone(bit: number, index: number): boolean {
    const filter = this.#filters[bit];
    return filter ? filter.passes(index) : this.fitAt(index) === 'yes';
  }

  /** Every filter a site fails, `usage` first and the rig left out, each marked when the site doesn't state the value. */
  failuresAt(index: number): string[] {
    return [
      ...(this.hasUsage(index) ? [] : ['usage']),
      ...this.#filters.flatMap(({ isStated, name, passes }) => {
        if (passes(index)) return [];
        return [isStated?.(index) === false ? `${name} (not stated)` : name];
      }),
    ];
  }

  /** Whether nothing a site publishes fails a filter: each one it fails reads a value it doesn't state. */
  isUndecided(index: number): boolean {
    return this.#filters.every(
      ({ isStated, passes }) => passes(index) || isStated?.(index) === false,
    );
  }

  /** Whether the site publishes the value the `bit`th filter reads. */
  isStated(bit: number, index: number): boolean {
    return this.#filters[bit]?.isStated?.(index) ?? true;
  }

  /**
   * For a site that failed only the filter `failed` names: counts it under that
   * filter in `counts` when the site doesn't publish the value the filter reads.
   */
  countUnstated(counts: number[], failed: number, index: number): void {
    const bit = 31 - Math.clz32(failed);
    if (!this.isStated(bit, index)) counts[bit] = (counts[bit] ?? 0) + 1;
  }

  #add(name: string, applied: AppliedFilters[string], filter: Omit<SiteFilter, 'name'>): void {
    this.applied[name] = applied;
    this.#filters.push({ name, ...filter });
  }

  #addHookups(hookups: readonly Hookup[]): void {
    if (hookups.length === 0) return;
    const byName = hookupColumns(this.#sites);
    const columns = hookups.map((hookup) => byName[hookup]);
    this.#add('hookups', [...hookups], {
      passes: (index) => columns.every((column) => column[index] === 1),
      // Known to lack one is a no; only an unanswered one leaves the site open.
      isStated: (index) => columns.some((column) => column[index] === 0),
    });
  }

  #addLimits({ minAmps, minPeople, partySize }: SiteCriteria): void {
    const { electric, maxAmps, maxPeople, requiredMinPeople } = this.#sites;
    if (minAmps !== undefined) {
      this.#add('min_amps', minAmps, {
        passes: (index) => (maxAmps[index] as number) >= minAmps,
        isStated: (index) => electric[index] === 0 || maxAmps[index] !== 0,
      });
    }
    if (minPeople !== undefined) {
      this.#add('min_people', minPeople, {
        passes: (index) => (maxPeople[index] as number) >= minPeople,
        isStated: (index) => maxPeople[index] !== 0,
      });
    }
    if (partySize !== undefined) {
      const tooSmall = (index: number) => partySize < (requiredMinPeople[index] as number);
      this.#add('party_size', partySize, {
        passes: (index) => !tooSmall(index) && partySize <= (maxPeople[index] as number),
        // A stated minimum can rule the party out even when the maximum is missing.
        isStated: (index) => maxPeople[index] !== 0 || tooSmall(index),
      });
    }
  }

  #addTypes(siteTypes: readonly SiteType[]): void {
    if (siteTypes.length === 0) return;
    const wanted = siteTypeBits(siteTypes);
    this.#add('site_types', [...siteTypes], {
      passes: (index) => isOfType(this.#sites, index, wanted),
    });
  }

  #addPlacement({ drivewayEntries, waterProximities }: SiteCriteria): void {
    const { drivewayEntry, waterProximity } = this.#sites;
    const addAnyOf = (
      name: string,
      values: readonly string[],
      wanted: number,
      column: Uint8Array,
    ) =>
      this.#add(name, [...values], {
        passes: (index) => ((column[index] as number) & wanted) !== 0,
        isStated: (index) => column[index] !== 0,
      });
    if (drivewayEntries.length > 0) {
      const wanted = drivewayEntryBits(drivewayEntries);
      addAnyOf('driveway_entry', drivewayEntries, wanted, drivewayEntry);
    }
    if (waterProximities.length > 0) {
      const wanted = waterProximityBits(waterProximities);
      addAnyOf('water_proximity', waterProximities, wanted, waterProximity);
    }
  }

  #addFlags({ accessible, petsAllowed }: SiteCriteria): void {
    const { accessibleBasis, pets } = this.#sites;
    if (accessible !== undefined) {
      this.#add('accessible', accessible, {
        passes: (index) => (accessibleBasis[index] !== 0) === accessible,
      });
    }
    if (petsAllowed !== undefined) {
      const wanted = petsAllowed ? 1 : 0;
      this.#add('pets_allowed', petsAllowed, {
        passes: (index) => pets[index] === wanted,
        isStated: (index) => pets[index] !== -1,
      });
    }
  }
}

/** The rig as `applied_filters` reports it, under the input's own names. */
function describeRig(rig: Rig): AppliedFilters[string] {
  const combinedFt = 'combinedFt' in rig ? rig.combinedFt : undefined;
  return {
    type: rig.type,
    ...(rig.lengthFt !== undefined && { length_ft: rig.lengthFt }),
    ...(combinedFt !== undefined && { combined_length_ft: combinedFt }),
  };
}

/**
 * The published limit that speaks for the rig, else the maximum vehicle length.
 * `NaN` when the site states neither, and for a tent, which no limit describes.
 */
export function limitFt(sites: SiteColumns, index: number, rig: Rig | undefined): number {
  if (rig?.type === 'tent') return Number.NaN;
  const own = rig ? equipmentFor(sites, index, rig.type).limitFt : Number.NaN;
  return Number.isNaN(own) ? (sites.maxVehicleFt[index] as number) : own;
}

/** `SiteColumns.accessibleBasis` for a site marked only by RIDB's flag. */
export const FLAG_ONLY = 2;

// ── Notices ─────────────────────────────────────────────────────────────

export const USAGE_NAMES = {
  overnight: 'overnight sites',
  day: 'day-use sites',
  any: 'sites',
} as const;

/** That `count` more would match if sites of the other usage were searched too. */
export const describeOtherUsage = (
  usage: SiteCriteria['usage'],
  count: number,
  { many, one }: Noun,
): string[] =>
  count === 0
    ? []
    : [
        `Only ${USAGE_NAMES[usage]} were searched; with usage: any, ${plural(count, `${one} matches`, `${many} match`)}.`,
      ];

/**
 * How many sites, or other records, each filter left out for a value RIDB
 * doesn't state. Bits are those of `names`; a count after the last of them is
 * of records that leave out several of the values and state nothing against the rest.
 */
export function describeUnstated(
  names: readonly string[],
  counts: readonly number[],
  { many, one }: Noun = { one: 'site', many: 'sites' },
): string[] {
  const parts = [...names, 'more than one filter'].flatMap((name, bit) => {
    const count = counts[bit] ?? 0;
    return count > 0 ? [`${plural(count, one, many)} by ${name}`] : [];
  });
  return parts.length === 0
    ? []
    : [
        `Otherwise matching ${many} left out because RIDB doesn't state the value: ${joinNames(parts)}.`,
      ];
}

export const describeFlagOnly = (count: number): string[] =>
  count === 0
    ? []
    : [
        `${plural(count, 'matching site is', 'matching sites are')} marked accessible only by a flag RIDB defines as reachable by vehicle; confirm with the campground.`,
      ];

// ── Sites by facility ───────────────────────────────────────────────────

/** Column indexes grouped by facility. The export lists sites in no useful order. */
export class SiteIndex {
  readonly #sites: Int32Array;
  /** `#sites` holds a facility's sites from `#starts[rowid]` to `#starts[rowid + 1]`. */
  readonly #starts: Int32Array;

  constructor({ facilityRowid, length }: SiteColumns) {
    const last = facilityRowid.reduce((top, rowid) => Math.max(top, rowid), 0);
    this.#starts = new Int32Array(last + 2);
    for (let i = 0; i < length; i++) (this.#starts[(facilityRowid[i] as number) + 1] as number)++;
    for (let rowid = 1; rowid < this.#starts.length; rowid++) {
      (this.#starts[rowid] as number) += this.#starts[rowid - 1] as number;
    }
    this.#sites = new Int32Array(length);
    const next = this.#starts.slice();
    for (let i = 0; i < length; i++) {
      this.#sites[(next[facilityRowid[i] as number] as number)++] = i;
    }
  }

  /** The column indexes of a facility's sites, by its `facility.rowid`. Empty when it has none. */
  of(facilityRowid: number): Int32Array {
    return this.#sites.subarray(this.#starts[facilityRowid], this.#starts[facilityRowid + 1] ?? 0);
  }
}

/** One index per generation, dropped with its columns. */
const indexes = new WeakMap<SiteColumns, SiteIndex>();

export function siteIndexOf(sites: SiteColumns): SiteIndex {
  let index = indexes.get(sites);
  if (!index) {
    index = new SiteIndex(sites);
    indexes.set(sites, index);
  }
  return index;
}

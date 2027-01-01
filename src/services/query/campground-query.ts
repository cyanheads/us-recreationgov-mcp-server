/**
 * @fileoverview Finds campgrounds by place and by what their individual sites
 * offer. SQL picks the campgrounds a place filter admits, and the site filters
 * and the fit rule then run over the generation's columns.
 * @module services/query/campground-query
 */

import type { Directory } from '@/services/directory/directory-store.js';
import { SITE_TYPES, type SiteColumns, type SiteType } from '@/services/directory/types.js';
import { type FacilityFields, facilityFields, readFacilityRows } from './facility-fields.js';
import {
  type AppliedFilters,
  addFilter,
  type Candidate,
  type Finder,
  filterNames,
  type PlaceFilters,
  type PlaceInput,
  placeFilters,
  type RecordOrder,
  readCandidates,
  readNearMisses,
  type SortedBy,
  sortedBy,
  sortOut,
} from './filters.js';
import { slicePage } from './finder-page.js';
import { type Fit, isTowed, nameRig, type Rig } from './fit.js';
import { joinNames, plural, withArticle } from './phrasing.js';
import {
  describeFlagOnly,
  describeOtherUsage,
  describeUnstated,
  FLAG_ONLY,
  limitFt,
  type SiteCriteria,
  SiteFilters,
  type SiteIndex,
  siteIndexOf,
  USAGE_NAMES,
} from './site-filters.js';
import type { Rerun } from './spelling.js';
import {
  describeHidden,
  describeOtherName,
  describePastEnd,
  describeUnplaced,
  describeZeroHit,
  type NearMiss,
  type Noun,
} from './zero-hit.js';

const CAMPGROUNDS: Noun = { one: 'campground', many: 'campgrounds' };

const CAMPGROUND_FINDER: Finder = {
  table: 'facility',
  place: 'facility',
  from: 'facility',
  scope: "facility.kind = 'campground'",
  search: 'facility_fts',
  page: { kind: 'facility', id: 'facility.id' },
};

/** Site criteria that leave out nothing. */
const NO_CRITERIA = {
  drivewayEntries: [],
  hookups: [],
  siteTypes: [],
  waterProximities: [],
} satisfies Omit<SiteCriteria, 'usage'>;

export interface CampgroundSearch extends PlaceInput {
  includeUnknownFit: boolean;
  includeUnlisted: boolean;
  limit: number;
  offset: number;
  /** Absent for the finder's own order. */
  order?: RecordOrder | undefined;
  reservable?: boolean | undefined;
  sites: SiteCriteria;
}

export interface CampgroundResult extends FacilityFields {
  /** Absent without site records: nothing says how many there are. */
  electric_sites?: number;
  longest_matching_limit_ft?: number;
  matching_sites: number;
  max_amps?: number;
  site_count: number;
  site_types: Partial<Record<SiteType, number>>;
  unknown_fit_sites?: number;
}

export interface CampgroundPage {
  applied: AppliedFilters;
  campgrounds: CampgroundResult[];
  hiddenUnlisted: number;
  nextOffset?: number;
  notices: string[];
  sortedBy: SortedBy;
  total: number;
  /** With a rig: campgrounds with no confirmed site and at least one unsettled. */
  unknownFitCampgrounds?: number;
}

/** What a campground's sites come to under the filters. */
interface SiteTally {
  /** Matching sites whose only accessibility evidence is RIDB's flag. */
  flagOnly: number;
  matching: number;
  /** Bit `n` set when a site fails only the `n`th site filter. */
  restoredBy: number;
  /** Sites of the requested usage. */
  siteCount: number;
  /** Public sites of any usage. */
  total: number;
  unknownFit: number;
  /**
   * For each site filter, the sites that fail only it, and only because RIDB
   * doesn't state the value. After the last, those that fail several, each for
   * the same reason.
   */
  unstated: number[];
  /** Whether a site of the other usage passes every filter. */
  usageRestores: boolean;
}

type Judged = Candidate & { tally: SiteTally };

/** Applies one search's site filters, campground by campground. */
class CampgroundScan {
  readonly filters: SiteFilters;
  readonly #includeUnknownFit: boolean;
  readonly #index: SiteIndex;
  readonly #sites: SiteColumns;
  /** By `facility.rowid`. One call meets a campground again for each spelling it tries. */
  readonly #tallies = new Map<number, SiteTally>();

  constructor(sites: SiteColumns, { includeUnknownFit, sites: criteria }: CampgroundSearch) {
    this.#sites = sites;
    this.#index = siteIndexOf(sites);
    this.#includeUnknownFit = includeUnknownFit;
    this.filters = new SiteFilters(sites, criteria);
  }

  judge(candidate: Candidate): Judged {
    const { rowid } = candidate;
    const tally = this.#tallies.get(rowid) ?? this.#tally(rowid);
    this.#tallies.set(rowid, tally);
    return { ...candidate, tally };
  }

  #accepts(fit: Fit | undefined): boolean {
    return fit === undefined || fit === 'yes' || (fit === 'unknown' && this.#includeUnknownFit);
  }

  #tally(facilityRowid: number): SiteTally {
    const { filters } = this;
    const indexes = this.#index.of(facilityRowid);
    const tally: SiteTally = {
      flagOnly: 0,
      matching: 0,
      restoredBy: 0,
      siteCount: 0,
      total: indexes.length,
      unknownFit: 0,
      unstated: [],
      usageRestores: false,
    };
    for (const index of indexes) {
      const { failed, fit } = filters.judge(index);
      const isFitAccepted = this.#accepts(fit);
      if (!filters.hasUsage(index)) {
        tally.usageRestores ||= failed === 0 && isFitAccepted;
        continue;
      }
      tally.siteCount++;
      if (failed === 0) {
        if (fit === 'unknown') tally.unknownFit++;
        else if (fit !== 'no') this.#countMatch(tally, index);
        if (!isFitAccepted) tally.restoredBy |= filters.rigBit;
      } else if (isFitAccepted && (failed & (failed - 1)) === 0) {
        tally.restoredBy |= failed;
        filters.countUnstated(tally.unstated, failed, index);
      } else if (filters.isUndecided(index) && this.#accepts(filters.fitAt(index))) {
        const several = filters.names.length;
        tally.unstated[several] = (tally.unstated[several] ?? 0) + 1;
      }
    }
    return tally;
  }

  #countMatch(tally: SiteTally, index: number): void {
    tally.matching++;
    if (this.#sites.accessibleBasis[index] === FLAG_ONLY) tally.flagOnly++;
  }

  /**
   * With a site filter, a campground needs a matching site. `usage` alone drops
   * only campgrounds whose sites are all of the other usage, so one without site
   * records stays.
   */
  isMatch({ tally }: Judged): boolean {
    if (!this.filters.isActive) return tally.total === 0 || tally.siteCount > 0;
    return tally.matching > 0 || (this.#includeUnknownFit && tally.unknownFit > 0);
  }

  /** Whether any of the campgrounds has a site of the usage that passes this one filter. */
  isMetAnywhere(bit: number, campgrounds: readonly Judged[]): boolean {
    return campgrounds.some(({ rowid }) =>
      this.#index
        .of(rowid)
        .some((index) => this.filters.hasUsage(index) && this.filters.passesAlone(bit, index)),
    );
  }

  /** The counts a result carries, over the campground's sites of the requested usage. */
  describe({ rowid, tally }: Judged): Omit<CampgroundResult, keyof FacilityFields> {
    const { electric, maxAmps, siteType } = this.#sites;
    const { filters } = this;
    const counts = new Map<SiteType, number>();
    let electricSites = 0;
    let highestAmps = 0;
    let longest = 0;
    for (const index of this.#index.of(rowid)) {
      if (!filters.hasUsage(index)) continue;
      const type = SITE_TYPES[siteType[index] as number] as SiteType;
      counts.set(type, (counts.get(type) ?? 0) + 1);
      electricSites += electric[index] as number;
      highestAmps = Math.max(highestAmps, maxAmps[index] as number);
      const { failed, fit } = filters.judge(index);
      if (failed === 0 && (fit === undefined || fit === 'yes')) {
        longest = Math.max(longest, limitFt(this.#sites, index, filters.rig) || 0);
      }
    }
    return {
      site_count: tally.siteCount,
      matching_sites: tally.matching,
      ...(filters.rig && { unknown_fit_sites: tally.unknownFit }),
      site_types: Object.fromEntries([...counts].sort(([, a], [, b]) => b - a)),
      ...(tally.siteCount > 0 && { electric_sites: electricSites }),
      ...(highestAmps > 0 && { max_amps: highestAmps }),
      ...(longest > 0 && { longest_matching_limit_ft: longest }),
    };
  }
}

/**
 * Runs one search and reads its page.
 *
 * @throws {McpError} `unknown_state`, `unknown_agency`, or `unknown_activity`.
 */
export function findCampgrounds(directory: Directory, search: CampgroundSearch): CampgroundPage {
  const { includeUnlisted, limit, offset, order, reservable } = search;
  const filters = placeFilters(directory, search, 'facility');
  if (reservable !== undefined) {
    addFilter(filters, 'reservable', reservable, 'facility.reservable = ?', reservable ? 1 : 0);
  }
  const scan = new CampgroundScan(directory.siteColumns(), search);
  const judged = readCandidates(directory, CAMPGROUND_FINDER, filters, {
    includeUnlisted,
    order,
  }).map((candidate) => scan.judge(candidate));
  const { hidden, shown, unplaced } = sortOut(judged.filter((record) => scan.isMatch(record)));
  const rerun: Rerun = (query, others) => {
    const isBare = others === 'none';
    const kept = isBare ? { ...filters, near: undefined, sql: [] } : filters;
    const sites = { ...NO_CRITERIA, usage: search.sites.usage };
    const by = isBare ? new CampgroundScan(directory.siteColumns(), { ...search, sites }) : scan;
    const searched = { ...kept, search: query };
    return readCandidates(directory, CAMPGROUND_FINDER, searched, {
      includeUnlisted,
      isSorted: false,
    }).filter((candidate) => by.isMatch(by.judge(candidate)));
  };
  const inScope = sortOut(judged).shown;
  const unknownOnly = inScope.filter(
    ({ tally }) => tally.matching === 0 && tally.unknownFit > 0,
  ).length;

  const { page, nextOffset } = slicePage(shown, offset, limit);
  const rows = readFacilityRows(
    directory,
    page.map(({ id }) => id),
  );
  return {
    applied: {
      ...filters.applied,
      ...scan.filters.applied,
      ...(search.includeUnknownFit && { include_unknown_fit: true }),
      ...(includeUnlisted && { include_unlisted: true }),
    },
    campgrounds: page.flatMap((record) => {
      const row = rows.get(record.id);
      if (!row) return [];
      return [
        { ...facilityFields(directory, row, record.distanceMiles), ...scan.describe(record) },
      ];
    }),
    total: shown.length,
    ...(nextOffset !== undefined && { nextOffset }),
    hiddenUnlisted: hidden.length,
    ...(scan.filters.rig && { unknownFitCampgrounds: unknownOnly }),
    sortedBy: sortedBy(filters, order),
    notices: [
      ...filters.notices,
      ...describeHidden(directory, CAMPGROUND_FINDER, hidden, CAMPGROUNDS),
      ...(shown.length === 0
        ? explainNoMatch(directory, search, filters, scan, rerun, hidden.length)
        : []),
      ...(shown.length > 0 && page.length === 0
        ? [describePastEnd(offset, shown.length, CAMPGROUNDS)]
        : []),
      ...(shown.length > 0
        ? describeOtherName(filters, CAMPGROUNDS, shown, {
            directory,
            finder: CAMPGROUND_FINDER,
            // One left out by its sites still shows that the name is spelled right.
            matched: judged,
            rerun,
          })
        : []),
      ...describeUnknownFit(unknownOnly, shown.length, search),
      ...describeSiteGaps(inScope, shown, scan.filters),
      ...describeUnplaced(unplaced, CAMPGROUNDS),
    ],
  };
}

// ── Notices ─────────────────────────────────────────────────────────────

function describeUnknownFit(count: number, total: number, search: CampgroundSearch): string[] {
  const { rig } = search.sites;
  if (!rig) return [];
  const notices: string[] = [];
  if (count > 0 && !search.includeUnknownFit) {
    const more = total > 0 ? 'more ' : '';
    const unsettled = plural(count, `${more}campground has`, `${more}campgrounds have`);
    notices.push(
      `${unsettled} sites whose fit RIDB doesn't settle. Repeat with include_unknown_fit: true to see ${count === 1 ? 'it' : 'them'}.`,
    );
  }
  if (total > 0 && isTowed(rig) && rig.combinedFt === undefined) {
    notices.push(
      'Matches are for the trailer alone. Compare driveway_ft in recreation_find_campsites, or pass rig.combined_length_ft.',
    );
  }
  return notices;
}

/** What the site filters couldn't judge, and matches that need confirming. */
function describeSiteGaps(
  inScope: readonly Judged[],
  shown: readonly Judged[],
  filters: SiteFilters,
): string[] {
  if (!filters.isActive) return [];
  const unstated = Array.from({ length: filters.names.length + 1 }, (_, bit) =>
    inScope.reduce((total, { tally }) => total + (tally.unstated[bit] ?? 0), 0),
  );
  const flagOnly = shown.reduce((total, { tally }) => total + tally.flagOnly, 0);
  const withoutSites = inScope.filter(({ tally }) => tally.total === 0).length;
  return [
    ...describeUnstated(filters.names, unstated),
    ...(withoutSites > 0
      ? [
          `${plural(withoutSites, 'campground in scope publishes', 'campgrounds in scope publish')} no site records, so site filters leave ${withoutSites === 1 ? 'it' : 'them'} out.`,
        ]
      : []),
    ...(filters.applied.accessible === true ? describeFlagOnly(flagOnly) : []),
  ];
}

function explainNoMatch(
  directory: Directory,
  search: CampgroundSearch,
  filters: PlaceFilters,
  scan: CampgroundScan,
  rerun: Rerun,
  hiddenMatches: number,
): string[] {
  const placeNames = filterNames(filters);
  const misses = readNearMisses(directory, CAMPGROUND_FINDER, filters, search)
    .filter(({ isHidden }) => !isHidden)
    .map((candidate) => scan.judge(candidate));
  const reachable = misses.filter(({ failed }) => failed === 0);
  const notices = describeZeroHit({
    directory,
    filters,
    finder: CAMPGROUND_FINDER,
    hiddenMatches,
    noun: CAMPGROUNDS,
    rerun,
    names: [...placeNames, ...scan.filters.names],
    misses: misses.map((record): NearMiss => {
      if (record.failed === 0) {
        // Only a site filter leaves out a campground without site records, so it returns with the last one.
        const isBack = record.tally.total === 0 && scan.filters.names.length === 1;
        const restoredBy = isBack ? 1 : record.tally.restoredBy;
        return { ...record, restoredBy: restoredBy << placeNames.length };
      }
      return { ...record, restoredBy: scan.isMatch(record) ? record.failed : 0 };
    }),
    ...describeReach(reachable, search, placeNames, scan),
  });
  const otherUsage = reachable.filter(({ tally }) => tally.usageRestores).length;
  return [...notices, ...describeOtherUsage(search.sites.usage, otherUsage, CAMPGROUNDS)];
}

/** How many campgrounds the place filters left, and what none of their sites offers. */
function describeReach(
  reachable: readonly Judged[],
  search: CampgroundSearch,
  placeNames: readonly string[],
  scan: CampgroundScan,
): { scope?: string } {
  const withSites = reachable.filter(({ tally }) => tally.siteCount > 0);
  if (withSites.length === 0 || !scan.filters.isActive) return {};
  const { near } = search;
  const others = placeNames.filter((name) => name !== 'near');
  const isOne = withSites.length === 1;
  const passed = [
    ...(near ? [`${isOne ? 'is' : 'are'} within ${near.radius_miles} miles`] : []),
    ...(others.length > 0
      ? [
          `${isOne ? 'passes' : 'pass'} the ${joinNames(others)} ${others.length === 1 ? 'filter' : 'filters'}`,
        ]
      : []),
  ];
  const reach = passed.length > 0 ? joinNames(passed) : `${isOne ? 'was' : 'were'} searched`;
  const missing = scan.filters.names.findIndex((_, bit) => !scan.isMetAnywhere(bit, withSites));
  const name = scan.filters.names[missing];
  const lack = name ? describeLack(name, search.sites) : 'that meets every site filter at once';
  return {
    scope: `${withSites.length.toLocaleString('en-US')} with ${USAGE_NAMES[search.sites.usage]} ${reach}, and ${isOne ? 'it has no site' : 'none has a site'} ${lack}.`,
  };
}

/** Finishes "none has a site …" for a filter no site in reach passes. */
function describeLack(name: string, criteria: SiteCriteria): string {
  switch (name) {
    case 'rig':
      return `confirmed for ${withArticle(nameRig(criteria.rig as Rig))}`;
    case 'min_amps':
      return criteria.minAmps === 50
        ? 'recorded with 50-amp service'
        : `recorded with ${criteria.minAmps}-amp service or more`;
    case 'hookups':
      return `recorded with ${joinNames(criteria.hookups)} hookups`;
    case 'min_people':
      return `recorded for ${plural(criteria.minPeople as number, 'person', 'people')} or more`;
    case 'party_size':
      return `recorded for a party of ${criteria.partySize}`;
    case 'site_types':
      return `of type ${joinNames(criteria.siteTypes, 'or')}`;
    case 'driveway_entry':
      return `recorded with a ${joinNames(criteria.drivewayEntries, 'or')} driveway`;
    case 'water_proximity':
      return `recorded as ${joinNames(criteria.waterProximities, 'or')}`;
    case 'pets_allowed':
      return `that says pets are ${criteria.petsAllowed ? '' : 'not '}allowed`;
    default:
      return criteria.accessible ? 'marked accessible' : 'without an accessible mark';
  }
}

/**
 * @fileoverview Lists the individual sites of known campgrounds under the same
 * site filters the campground finder uses, each with the reason for its fit
 * verdict.
 * @module services/query/campsite-query
 */

import type { Directory } from '@/services/directory/directory-store.js';
import type {
  AccessibleBasis,
  CampsiteRow,
  DrivewayEntry,
  DrivewaySurface,
  FacilityRow,
  Shade,
  SiteColumns,
  SiteEquipment,
  SiteType,
  SiteUsage,
  SqlBoolean,
} from '@/services/directory/types.js';
import type { AppliedFilters } from './filters.js';
import {
  describeFit,
  equipmentFor,
  evaluateFit,
  FITS,
  type Fit,
  fitOf,
  isTowed,
  type Rig,
} from './fit.js';
import { campsiteUrl, facilityPage, type RecordPage } from './page-url.js';
import { joinNames, plural } from './phrasing.js';
import { present } from './present.js';
import {
  describeFlagOnly,
  describeUnstated,
  FLAG_ONLY,
  limitFt,
  nameRig,
  type SiteCriteria,
  SiteFilters,
  siteIndexOf,
  USAGE_NAMES,
} from './site-filters.js';
import { describePastEnd, type Noun } from './zero-hit.js';

const SITES: Noun = { one: 'site', many: 'sites' };

export const SITE_DETAILS = ['attributes', 'equipment'] as const;
export type SiteDetail = (typeof SITE_DETAILS)[number];

export interface CampsiteSearch {
  facilityIds: readonly string[];
  /** Verdicts to return; undefined when the caller left it to the default. */
  fits?: readonly Fit[] | undefined;
  include: readonly SiteDetail[];
  limit: number;
  loop?: string | undefined;
  offset: number;
  sites: SiteCriteria;
}

export interface CampsiteResult {
  accessible: boolean;
  accessible_basis?: AccessibleBasis;
  amps?: number[];
  attributes?: Record<string, string>;
  booking_url?: string;
  campsite_id: string;
  driveway_entry?: DrivewayEntry;
  driveway_ft?: number;
  driveway_surface?: DrivewaySurface;
  electric: boolean;
  equipment?: SiteEquipment[];
  equipment_limit_ft?: number;
  facility_id: string;
  fit?: Fit;
  fit_basis?: string;
  latitude?: number;
  longitude?: number;
  loop?: string;
  max_people?: number;
  max_vehicle_ft?: number;
  max_vehicles?: number;
  name: string;
  overhead_clearance_ft?: number;
  pets_allowed?: boolean;
  raw_type: string;
  sewer?: boolean;
  shade?: Shade;
  site_type: SiteType;
  usage: SiteUsage;
  water?: boolean;
}

/** One requested facility, in the order asked. */
export interface CampsiteFacility {
  facility_id: string;
  found: boolean;
  matching: number;
  name?: string;
  site_count: number;
  unknown_fit: number;
}

export interface CampsitePage {
  applied: AppliedFilters;
  campsites: CampsiteResult[];
  facilities: CampsiteFacility[];
  nextOffset?: number;
  notices: string[];
  total: number;
}

const DEFAULT_FITS: readonly Fit[] = ['yes', 'unknown'];

type SiteFacility = Pick<FacilityRow, 'id' | 'kind' | 'name' | 'reservable' | 'rowid'>;

/** One site under consideration. */
interface Entry {
  facility: CampsiteFacility;
  /** Bit `n` set when it fails the `n`th of the search's filters; stops counting at two. */
  failed: number;
  fit: Fit | undefined;
  index: number;
  label: SiteLabel;
}

interface SiteLabel {
  id: string;
  loop: string | null;
  name: string;
  rowid: number;
}

/** Orders `2` before `10`, and `A2` before `A10`. */
export const naturally = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

const foldLoop = (loop: string | null) => (loop ?? '').trim().toLowerCase();

const isSingle = (bits: number) => bits !== 0 && (bits & (bits - 1)) === 0;

/** Runs one search over the facilities asked for and reads its page. */
export function findCampsites(directory: Directory, search: CampsiteSearch): CampsitePage {
  const { facilityIds, include, limit, loop, offset } = search;
  const columns = directory.siteColumns();
  const filters = new SiteFilters(columns, search.sites);
  const { rig } = filters;
  const fits = rig ? (search.fits ?? DEFAULT_FITS) : FITS;
  const names = [...filters.names, ...(loop === undefined ? [] : ['loop'])];
  const loopBit = 1 << filters.names.length;

  const rows = readFacilities(directory, facilityIds);
  const labels = readLabels(directory, facilityIds);
  const entries: Entry[] = [];
  const facilities = facilityIds.map((id): CampsiteFacility => {
    const row = rows.get(id);
    const facility: CampsiteFacility = {
      facility_id: id,
      found: row !== undefined,
      ...(row && { name: row.name }),
      site_count: 0,
      matching: 0,
      unknown_fit: 0,
    };
    for (const index of row ? siteIndexOf(columns).of(row.rowid) : []) {
      const label = labels.get(columns.rowid[index] as number);
      if (!label) continue;
      const verdict = filters.judge(index);
      const isInLoop = loop === undefined || foldLoop(label.loop) === foldLoop(loop);
      const failed = verdict.failed | (isInLoop ? 0 : loopBit);
      const { fit } = verdict;
      entries.push({ facility, index, label, failed, fit });
      if (!filters.hasUsage(index)) continue;
      facility.site_count++;
      if (failed !== 0) continue;
      if (fit === 'unknown') facility.unknown_fit++;
      else if (fit !== 'no') facility.matching++;
    }
    return facility;
  });

  const ofUsage = entries.filter(({ index }) => filters.hasUsage(index));
  const isFitWanted = ({ fit }: Entry) => fit === undefined || fits.includes(fit);
  const matches = ofUsage
    .filter((entry) => entry.failed === 0 && isFitWanted(entry))
    .sort(
      (a, b) =>
        facilities.indexOf(a.facility) - facilities.indexOf(b.facility) ||
        (rig ? FITS.indexOf(a.fit as Fit) - FITS.indexOf(b.fit as Fit) : 0) ||
        naturally.compare(a.label.loop ?? '', b.label.loop ?? '') ||
        naturally.compare(a.label.name, b.label.name) ||
        naturally.compare(a.label.id, b.label.id),
    );
  const page = matches.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  const context: NoticeContext = {
    columns,
    directory,
    entries,
    facilities,
    filters,
    isFitWanted,
    matches,
    names,
    rows,
    search,
  };
  return {
    applied: {
      facility_ids: [...facilityIds],
      ...filters.applied,
      ...(rig && { fits: [...fits] }),
      ...(loop !== undefined && { loop }),
    },
    campsites: readSites(directory, columns, page, { include, rig, rows }),
    facilities,
    total: matches.length,
    ...(page.length > 0 && nextOffset < matches.length && { nextOffset }),
    notices: [
      ...describeFacilities(context),
      ...(matches.length === 0 ? explainNoSites(context) : []),
      ...(matches.length > 0 && page.length === 0
        ? [describePastEnd(offset, matches.length, SITES)]
        : []),
      ...(matches.some(({ fit }) => fit === 'yes') ? [] : describeVerdicts(context)),
      ...describeRigNotes(context),
      ...describeUnstated(names, countUnstated(context)),
      ...(search.sites.accessible
        ? describeFlagOnly(
            matches.filter(({ index }) => columns.accessibleBasis[index] === FLAG_ONLY).length,
          )
        : []),
    ],
  };
}

// ── Reading rows ────────────────────────────────────────────────────────

function readFacilities({ handle }: Directory, ids: readonly string[]): Map<string, SiteFacility> {
  const rows = handle
    .prepare<SiteFacility>(
      `SELECT rowid, id, name, kind, reservable FROM facility
       WHERE id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(ids));
  return new Map(rows.map((row) => [row.id, row]));
}

/** What the order and the `loop` filter need, which the columns leave out. */
function readLabels({ handle }: Directory, facilityIds: readonly string[]): Map<number, SiteLabel> {
  const rows = handle
    .prepare<SiteLabel>(
      `SELECT rowid, id, name, loop FROM campsite
       WHERE facility_id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(facilityIds));
  return new Map(rows.map((row) => [row.rowid, row]));
}

const asBoolean = (value: SqlBoolean | null) => (value === null ? null : value === 1);

const orNull = (value: number) => (Number.isNaN(value) ? null : value);

function readSites(
  directory: Directory,
  columns: SiteColumns,
  page: readonly Entry[],
  options: {
    include: readonly SiteDetail[];
    rig: Rig | undefined;
    rows: ReadonlyMap<string, SiteFacility>;
  },
): CampsiteResult[] {
  const { include, rig, rows } = options;
  const pages = new Map(
    [...rows.values()].map((row): [string, RecordPage] => [
      row.id,
      facilityPage(directory, { id: row.id, kind: row.kind, reservable: row.reservable === 1 }),
    ]),
  );
  const sites = directory.handle
    .prepare<CampsiteRow>(
      'SELECT rowid, * FROM campsite WHERE rowid IN (SELECT value FROM json_each(?))',
    )
    .all(JSON.stringify(page.map(({ label }) => label.rowid)));
  const siteByRowid = new Map(sites.map((site) => [site.rowid, site]));
  return page.flatMap(({ index, label }) => {
    const site = siteByRowid.get(label.rowid);
    if (!site) return [];
    const reason = rig && evaluateFit(columns, index, rig);
    const amps = JSON.parse(site.amps) as number[];
    return [
      present({
        campsite_id: site.id,
        facility_id: site.facility_id,
        name: site.name,
        loop: site.loop,
        site_type: site.site_type,
        raw_type: site.raw_type,
        usage: site.usage,
        fit: reason && fitOf(reason),
        fit_basis: rig && reason && describeFit(columns, index, rig, reason),
        max_vehicle_ft: site.v_ft,
        equipment_limit_ft:
          rig && rig.type !== 'tent'
            ? orNull(equipmentFor(columns, index, rig.type).limitFt)
            : null,
        amps: amps.length > 0 ? amps : null,
        electric: site.electric === 1,
        water: asBoolean(site.water),
        sewer: asBoolean(site.sewer),
        max_people: site.max_people,
        max_vehicles: site.max_vehicles,
        driveway_ft: site.d_ft,
        driveway_entry: site.entry,
        driveway_surface: site.surface,
        overhead_clearance_ft: site.clearance_ft,
        shade: site.shade,
        accessible: site.accessible === 1,
        accessible_basis: site.accessible_basis,
        pets_allowed: asBoolean(site.pets),
        latitude: site.lat,
        longitude: site.lon,
        booking_url: campsiteUrl(site.id, pages.get(site.facility_id) ?? {}),
        attributes: include.includes('attributes')
          ? (JSON.parse(site.attributes) as Record<string, string>)
          : null,
        equipment: include.includes('equipment')
          ? (JSON.parse(site.equipment) as SiteEquipment[])
          : null,
      }),
    ];
  });
}

// ── Notices ─────────────────────────────────────────────────────────────

interface NoticeContext {
  columns: SiteColumns;
  directory: Directory;
  /** Every site of the facilities asked for, of any usage. */
  entries: readonly Entry[];
  facilities: readonly CampsiteFacility[];
  filters: SiteFilters;
  isFitWanted: (entry: Entry) => boolean;
  matches: readonly Entry[];
  /** The bits of `Entry.failed`. */
  names: readonly string[];
  rows: ReadonlyMap<string, SiteFacility>;
  search: CampsiteSearch;
}

/** IDs that name no facility, and facilities without site records. */
function describeFacilities({ directory, entries, facilities, rows }: NoticeContext): string[] {
  const notices: string[] = [];
  const unknown = facilities.filter(({ found }) => !found).map(({ facility_id: id }) => id);
  if (unknown.length > 0) {
    notices.push(
      `No facility has the ID ${joinNames(unknown, 'or')}; recreation_find_campgrounds returns the IDs to pass.`,
    );
  }
  const withSites = new Set(entries.map(({ facility }) => facility.facility_id));
  for (const row of rows.values()) {
    if (withSites.has(row.id)) continue;
    const { url } = facilityPage(directory, {
      id: row.id,
      kind: row.kind,
      reservable: row.reservable === 1,
    });
    notices.push(
      `RIDB publishes no individual sites for ${row.name} (${row.id})${url ? `; use its booking_url, ${url}` : ''}.`,
    );
  }
  return notices;
}

function describeRigNotes({ entries, filters, matches, search }: NoticeContext): string[] {
  const { rig } = filters;
  if (!rig) {
    return search.fits ? ['fits applies only with a rig, so it was ignored.'] : [];
  }
  if (entries.length === 0) return [];
  const notices = [
    "Fit compares each site's published numbers. Road, height, and campground-wide limits are in the description from recreation_get_facilities.",
  ];
  if (isTowed(rig) && rig.combinedFt === undefined && matches.some(({ fit }) => fit === 'yes')) {
    notices.unshift(
      'A yes is for the trailer alone. Compare driveway_ft, or pass rig.combined_length_ft.',
    );
  }
  return notices;
}

function countUnstated({ entries, filters, isFitWanted }: NoticeContext): number[] {
  const counts: number[] = [];
  for (const entry of entries) {
    const { failed, index } = entry;
    if (!isSingle(failed) || !filters.hasUsage(index) || !isFitWanted(entry)) continue;
    const bit = 31 - Math.clz32(failed);
    if (!filters.isStated(bit, index)) counts[bit] = (counts[bit] ?? 0) + 1;
  }
  return counts;
}

/** How the sites that pass every other filter came out, when none is a confirmed match. */
function describeVerdicts({ columns, entries, filters, search }: NoticeContext): string[] {
  const { rig } = filters;
  const judged = entries.filter(({ failed, index }) => failed === 0 && filters.hasUsage(index));
  if (!rig || judged.length === 0) return [];
  const present = FITS.map((fit) => ({
    fit,
    count: judged.filter((entry) => entry.fit === fit).length,
  })).filter(({ count }) => count > 0);
  const counts = present.map(({ count, fit }) => `${plural(count, 'is', 'are')} ${fit}`);
  const longest = judged.reduce(
    (top, { index }) => Math.max(top, limitFt(columns, index, rig) || 0),
    0,
  );
  const isAnyYes = present[0]?.fit === 'yes';
  const unseen = present
    .map(({ fit }) => fit)
    .filter((fit) => !(search.fits ?? DEFAULT_FITS).includes(fit));
  return [
    `${isAnyYes ? 'For' : 'No site is confirmed for'} a ${nameRig(rig)}${isAnyYes ? ',' : ':'} ${joinNames(counts)}.`,
    ...(longest > 0 ? [`The longest limit these sites publish is ${longest} ft.`] : []),
    ...(unseen.length > 0
      ? [`Repeat with fits: [${unseen.join(', ')}] for the reason at each.`]
      : []),
  ];
}

/** Why no site came back, for facilities that have some. */
function explainNoSites({ entries, filters, isFitWanted, names, search }: NoticeContext): string[] {
  if (entries.length === 0) return [];
  const ofUsage = entries.filter(({ index }) => filters.hasUsage(index));
  const notices = ['No site matched.'];
  // A site that passes everything but the rig is explained by its verdict instead.
  if (!ofUsage.some(({ failed }) => failed === 0)) {
    notices.push(...describeSiteRemedy(ofUsage.filter(isFitWanted), names));
  }
  if (search.loop !== undefined) notices.push(...describeLoops(entries, search.loop));
  const others = entries.filter(
    (entry) => !filters.hasUsage(entry.index) && entry.failed === 0 && isFitWanted(entry),
  ).length;
  if (others > 0) {
    notices.push(
      `Only ${USAGE_NAMES[search.sites.usage]} were searched; with usage: any, ${plural(others, 'site matches', 'sites match')}.`,
    );
  }
  return notices;
}

/** The one filter whose removal brings back the most sites. */
function describeSiteRemedy(entries: readonly Entry[], names: readonly string[]): string[] {
  const counts = names.map(
    (_, bit) => entries.filter(({ failed }) => isSingle(failed) && failed === 1 << bit).length,
  );
  const most = Math.max(0, ...counts);
  if (most > 0)
    return [`Without ${names[counts.indexOf(most)]}, ${plural(most, 'matches', 'match')}.`];
  return names.length > 1 ? ['Dropping any one filter still leaves none.'] : [];
}

/** The loops there are among all the sites, of any usage, when none has the name asked for. */
function describeLoops(entries: readonly Entry[], loop: string): string[] {
  if (entries.some(({ label }) => foldLoop(label.loop) === foldLoop(loop))) return [];
  const loops = [...new Set(entries.flatMap(({ label }) => (label.loop ? [label.loop] : [])))];
  if (loops.length === 0) return ['None of these sites names a loop.'];
  const names = joinNames(loops.sort(naturally.compare));
  return [
    `No loop is named "${loop}"; ${loops.length === 1 ? 'the only loop is' : 'the loops are'} ${names}.`,
  ];
}

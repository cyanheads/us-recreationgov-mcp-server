/**
 * @fileoverview Lists the individual sites of known campgrounds, or sites named
 * by ID, under the same site filters the campground finder uses, each with the
 * reason for its fit verdict.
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
  WaterProximity,
} from '@/services/directory/types.js';
import {
  describeUnknownCampsites,
  describeUnknownFacilities,
  labelFacility,
} from './facility-ids.js';
import type { AppliedFilters } from './filters.js';
import { slicePage } from './finder-page.js';
import {
  describeFit,
  equipmentFor,
  evaluateFit,
  FITS,
  type Fit,
  fitOf,
  isTowed,
  nameRig,
  type Rig,
} from './fit.js';
import { campsiteUrl, facilityPage, type RecordPage } from './page-url.js';
import { joinNames, plural, printedName, quoteName } from './phrasing.js';
import { present } from './present.js';
import {
  describeFlagOnly,
  describeOtherUsage,
  describeUnstated,
  FLAG_ONLY,
  limitFt,
  type SiteCriteria,
  SiteFilters,
  siteIndexOf,
} from './site-filters.js';
import { describePastEnd, type Noun } from './zero-hit.js';

const SITES: Noun = { one: 'site', many: 'sites' };

export const SITE_DETAILS = ['attributes', 'equipment'] as const;
export type SiteDetail = (typeof SITE_DETAILS)[number];

export interface CampsiteSearch {
  /** The sites to look up. Empty for all those of `facilityIds`. */
  campsiteIds: readonly string[];
  /** Empty for the facilities of `campsiteIds`. One of the two holds something. */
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
  water_proximity?: WaterProximity[];
}

/** One facility asked about, in the order asked. */
export interface CampsiteFacility {
  facility_id: string;
  found: boolean;
  listed?: boolean;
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
  facility_id: string;
  id: string;
  loop: string | null;
  name: string;
  rowid: number;
}

/** Orders `2` before `10`, and `A2` before `A10`. */
const naturally = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** What two spellings of one loop share: the name as a notice prints it, in lower case. */
const loopKey = (loop: string) => printedName(loop).toLowerCase();

export interface LoopCount {
  count: number;
  name: string;
}

/**
 * One entry per loop, in natural order. RIDB types some loops in two letter
 * cases; the spelling most sites have stands for both.
 */
export function mergeLoops(spellings: readonly LoopCount[]): LoopCount[] {
  const loops = new Map<string, LoopCount>();
  const byCount = [...spellings].sort(
    (a, b) => b.count - a.count || Number(a.name > b.name) - Number(a.name < b.name),
  );
  for (const { count, name } of byCount) {
    const loop = loops.get(loopKey(name));
    if (loop) loop.count += count;
    else loops.set(loopKey(name), { count, name });
  }
  return [...loops.values()].sort((a, b) => naturally.compare(a.name, b.name));
}

/** The bit of `Entry.failed` for a site outside the loop asked for. */
const loopBitOf = (filters: SiteFilters) => 1 << filters.names.length;

const isSingle = (bits: number) => bits !== 0 && (bits & (bits - 1)) === 0;

/** Runs one search over the facilities asked for and reads its page. */
export function findCampsites(directory: Directory, search: CampsiteSearch): CampsitePage {
  const { campsiteIds, include, limit, loop, offset } = search;
  const columns = directory.siteColumns();
  const filters = new SiteFilters(columns, search.sites);
  const { rig } = filters;
  const named = campsiteIds.length > 0 ? readNamedSites(directory, campsiteIds) : undefined;
  // Whoever names a site wants its verdict, a no included.
  const fits = rig ? (search.fits ?? (named ? FITS : DEFAULT_FITS)) : FITS;
  const names = [...filters.names, ...(loop === undefined ? [] : ['loop'])];
  const wantedLoop = loop === undefined ? undefined : loopKey(loop);

  const facilityIds =
    search.facilityIds.length > 0
      ? search.facilityIds
      : [...new Set((named ?? []).map(({ facility_id: id }) => id))];
  const rows = readFacilities(directory, facilityIds);
  const labels = new Map(
    (named ?? readLabels(directory, 'facility_id', facilityIds)).map((label) => [
      label.rowid,
      label,
    ]),
  );
  const entries: Entry[] = [];
  const facilities = facilityIds.map((id): CampsiteFacility => {
    const row = rows.get(id);
    const listed = row && facilityPage(directory, row).listed;
    const facility: CampsiteFacility = {
      facility_id: id,
      found: row !== undefined,
      ...(row && { name: row.name }),
      ...(listed !== undefined && { listed }),
      site_count: 0,
      matching: 0,
      unknown_fit: 0,
    };
    for (const index of row ? siteIndexOf(columns).of(row.rowid) : []) {
      if (filters.hasUsage(index)) facility.site_count++;
      const label = labels.get(columns.rowid[index] as number);
      // A site nobody named is only counted.
      if (!label) continue;
      const verdict = filters.judge(index);
      const isInLoop =
        wantedLoop === undefined || (label.loop !== null && loopKey(label.loop) === wantedLoop);
      const failed = verdict.failed | (isInLoop ? 0 : loopBitOf(filters));
      const { fit } = verdict;
      entries.push({ facility, index, label, failed, fit });
      if (failed !== 0 || !filters.hasUsage(index)) continue;
      if (fit === 'unknown') facility.unknown_fit++;
      else if (fit !== 'no') facility.matching++;
    }
    return facility;
  });

  const ofUsage = entries.filter(({ index }) => filters.hasUsage(index));
  const isFitWanted = ({ fit }: Pick<Entry, 'fit'>) => fit === undefined || fits.includes(fit);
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
  const { page, nextOffset } = slicePage(matches, offset, limit);
  const context: NoticeContext = {
    columns,
    directory,
    entries,
    facilities,
    filters,
    fits,
    isFitWanted,
    matches,
    named,
    names,
    rows,
    search,
  };
  return {
    applied: {
      ...(search.facilityIds.length > 0 && { facility_ids: [...search.facilityIds] }),
      ...(named && { campsite_ids: [...campsiteIds] }),
      ...filters.applied,
      ...(rig && { fits: [...fits] }),
      ...(loop !== undefined && { loop }),
    },
    campsites: readSites(directory, columns, page, { include, rig, rows }),
    facilities,
    total: matches.length,
    ...(nextOffset !== undefined && { nextOffset }),
    notices: [
      ...describeFacilities(context),
      ...describeNamed(context),
      ...(matches.length === 0 ? explainNoSites(context) : []),
      ...(matches.length > 0 && page.length === 0
        ? [describePastEnd(offset, matches.length, SITES)]
        : []),
      ...describeDayUse(context),
      ...(matches.some(({ fit }) => fit === 'yes') ? [] : describeVerdicts(context)),
      ...describeRigNotes(context),
      ...(named ? describeLeftOut(context) : describeUnstated(names, countUnstated(context))),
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
const readLabels = (
  { handle }: Directory,
  column: 'facility_id' | 'id',
  ids: readonly string[],
): SiteLabel[] =>
  handle
    .prepare<SiteLabel>(
      `SELECT rowid, id, facility_id, name, loop FROM campsite
       WHERE ${column} IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(ids));

/** The sites with these IDs, in the order asked. */
function readNamedSites(directory: Directory, ids: readonly string[]): SiteLabel[] {
  const labels = new Map(readLabels(directory, 'id', ids).map((label) => [label.id, label]));
  return ids.flatMap((id) => labels.get(id) ?? []);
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
    [...rows.values()].map((row): [string, RecordPage] => [row.id, facilityPage(directory, row)]),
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
    const waterProximity = JSON.parse(site.water_proximity) as WaterProximity[];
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
        water_proximity: waterProximity.length > 0 ? waterProximity : null,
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
  /** Every site asked about, of any usage: the named ones, else all the facilities have. */
  entries: readonly Entry[];
  facilities: readonly CampsiteFacility[];
  filters: SiteFilters;
  /** The verdicts returned. */
  fits: readonly Fit[];
  isFitWanted: (entry: Pick<Entry, 'fit'>) => boolean;
  matches: readonly Entry[];
  /** The sites `campsiteIds` names that exist, wherever they are. Undefined without the input. */
  named: readonly SiteLabel[] | undefined;
  /** The bits of `Entry.failed`. */
  names: readonly string[];
  rows: ReadonlyMap<string, SiteFacility>;
  search: CampsiteSearch;
}

/** IDs that name no facility, and facilities without site records. */
function describeFacilities({ columns, directory, facilities, rows }: NoticeContext): string[] {
  const notices = describeUnknownFacilities(
    directory,
    facilities.filter(({ found }) => !found).map(({ facility_id: id }) => id),
    'recreation_find_campgrounds',
  );
  for (const row of rows.values()) {
    if (siteIndexOf(columns).of(row.rowid).length > 0) continue;
    const { url } = facilityPage(directory, row);
    notices.push(
      `RIDB publishes no individual sites for ${labelFacility({ facility_id: row.id, name: row.name })}${url ? `; use its booking_url, ${url}` : ''}.`,
    );
  }
  return notices;
}

/** Named sites that don't exist, and those that are at none of the facilities asked for. */
function describeNamed({ directory, facilities, named, search }: NoticeContext): string[] {
  if (!named) return [];
  const known = new Set(named.map(({ id }) => id));
  const asked = new Set(facilities.map(({ facility_id: id }) => id));
  const elsewhere = named.filter(({ facility_id: id }) => !asked.has(id));
  return [
    ...describeUnknownCampsites(
      directory,
      search.campsiteIds.filter((id) => !known.has(id)),
    ),
    ...(elsewhere.length > 0
      ? [
          `Sites asked for that are not at a facility in facility_ids: ${joinNames(elsewhere.map(({ facility_id, id }) => `${id} (facility ${facility_id})`))}.`,
        ]
      : []),
  ];
}

/**
 * Which named sites the filters left out, and by what. With this and
 * {@link describeNamed}, every ID asked for is in the rows or in the notice.
 */
function describeLeftOut({
  entries,
  filters,
  isFitWanted,
  matches,
  named = [],
}: NoticeContext): string[] {
  const matched = new Set(matches);
  const entryBySite = new Map(entries.map((entry) => [entry.label, entry]));
  const idsByCause = new Map<string, string[]>();
  for (const label of named) {
    const entry = entryBySite.get(label);
    if (!entry || matched.has(entry)) continue;
    const { failed, index } = entry;
    const causes = [
      ...filters.failuresAt(index),
      ...(failed & loopBitOf(filters) ? ['loop'] : []),
      ...(isFitWanted({ fit: filters.fitAt(index) }) ? [] : ['fits']),
    ];
    const cause = joinNames(causes);
    idsByCause.set(cause, [...(idsByCause.get(cause) ?? []), label.id]);
  }
  if (idsByCause.size === 0) return [];
  const parts = [...idsByCause].map(([cause, ids]) => `${joinNames(ids)} by ${cause}`);
  return [`Sites asked for but left out: ${parts.join('; ')}.`];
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

/** For each of `names`, and after them for several at once, the sites only silence leaves out. */
function countUnstated({ entries, filters, isFitWanted, names }: NoticeContext): number[] {
  const counts: number[] = [];
  for (const entry of entries) {
    const { failed, index } = entry;
    if (failed === 0 || !filters.hasUsage(index)) continue;
    if (isSingle(failed)) {
      if (isFitWanted(entry)) filters.countUnstated(counts, failed, index);
    } else if (
      (failed & loopBitOf(filters)) === 0 &&
      filters.isUndecided(index) &&
      isFitWanted({ fit: filters.fitAt(index) })
    ) {
      counts[names.length] = (counts[names.length] ?? 0) + 1;
    }
  }
  return counts;
}

/** How the sites that pass every other filter came out, when none is a confirmed match. */
function describeVerdicts({ columns, entries, filters, fits }: NoticeContext): string[] {
  const { rig } = filters;
  const judged = entries.filter(({ failed, index }) => failed === 0 && filters.hasUsage(index));
  if (!rig || judged.length === 0) return [];
  const verdicts = FITS.map((fit) => ({
    fit,
    count: judged.filter((entry) => entry.fit === fit).length,
  })).filter(({ count }) => count > 0);
  const counts = verdicts.map(({ count, fit }) => `${plural(count, 'is', 'are')} ${fit}`);
  const isAnyYes = verdicts[0]?.fit === 'yes';
  const unseen = verdicts.map(({ fit }) => fit).filter((fit) => !fits.includes(fit));
  return [
    `${isAnyYes ? 'For' : 'No site is confirmed for'} a ${nameRig(rig)}${isAnyYes ? ',' : ':'} ${joinNames(counts)}.`,
    ...describeLongest(
      columns,
      judged.map(({ index }) => index),
      rig,
    ),
    ...(unseen.length > 0
      ? [`Repeat with fits: [${unseen.join(', ')}] for the reason at each.`]
      : []),
  ];
}

/**
 * The longest limit these sites publish. For a towed rig, a maximum that stands
 * alone counts the tow vehicle, so it is given apart from the rig's own limits:
 * as one number, 48 ft would read as room for a 30 ft trailer.
 */
function describeLongest(columns: SiteColumns, indexes: readonly number[], rig: Rig): string[] {
  if (rig.type === 'tent') return [];
  const { type } = rig;
  const isOwn = (index: number) => !Number.isNaN(equipmentFor(columns, index, type).limitFt);
  const longestOf = (sites: readonly number[]) =>
    sites.reduce((top, index) => Math.max(top, limitFt(columns, index, rig) || 0), 0);
  if (!isTowed(rig)) {
    const longest = longestOf(indexes);
    return longest > 0 ? [`The longest limit these sites publish is ${longest} ft.`] : [];
  }
  const own = longestOf(indexes.filter(isOwn));
  const whole = longestOf(indexes.filter((index) => !isOwn(index)));
  return [
    ...(own > 0 ? [`The longest limit these sites publish for the rig alone is ${own} ft.`] : []),
    ...(whole > 0
      ? [
          `Where only a maximum vehicle length is published, which counts the tow vehicle too, the longest is ${whole} ft.`,
        ]
      : []),
  ];
}

/**
 * That matches for a rig, or some among overnight sites, are day-use ones. The
 * campground finder leaves those out by default, so its count is lower.
 */
function describeDayUse({ columns, filters, matches, search }: NoticeContext): string[] {
  if (search.sites.usage !== 'any') return [];
  const count = matches.filter(({ index }) => columns.usage[index] === 1).length;
  if (count === 0 || (count === matches.length && !filters.rig)) return [];
  return [
    `${plural(count, 'of the matches is a day-use site', 'of the matches are day-use sites')}, not for an overnight stay; usage: overnight leaves ${count === 1 ? 'it' : 'them'} out.`,
  ];
}

/** Why no site came back, for facilities that have some. */
function explainNoSites(context: NoticeContext): string[] {
  const { directory, entries, facilities, filters, isFitWanted, named, names, search } = context;
  if (entries.length === 0) return [];
  const ofUsage = entries.filter(({ index }) => filters.hasUsage(index));
  const notices = ['No site matched.'];
  // A site that passes everything but the rig is explained by its verdict instead.
  if (!named && !ofUsage.some(({ failed }) => failed === 0)) {
    notices.push(...describeSiteRemedy(ofUsage.filter(isFitWanted), names));
  }
  if (search.loop !== undefined) notices.push(...describeLoops(directory, facilities, search.loop));
  // For named sites, what left each one out is said instead.
  if (named) return notices;
  const others = entries.filter(
    (entry) => !filters.hasUsage(entry.index) && entry.failed === 0 && isFitWanted(entry),
  ).length;
  return [...notices, ...describeOtherUsage(search.sites.usage, others, SITES)];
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

/** The loops of these facilities, whatever the sites' usage, when none has the name asked for. */
function describeLoops(
  { handle }: Directory,
  facilities: readonly CampsiteFacility[],
  loop: string,
): string[] {
  const loops = mergeLoops(
    handle
      .prepare<LoopCount>(
        `SELECT loop AS name, count(*) AS count FROM campsite
         WHERE facility_id IN (SELECT value FROM json_each(?)) AND loop IS NOT NULL
         GROUP BY loop`,
      )
      .all(JSON.stringify(facilities.map(({ facility_id: id }) => id))),
  ).map(({ name }) => name);
  if (loops.some((name) => loopKey(name) === loopKey(loop))) return [];
  if (loops.length === 0) return ['None of these sites names a loop.'];
  return [
    `No loop is named "${loop}"; ${loops.length === 1 ? 'the only loop is' : 'the loops are'} ${joinNames(loops.map(quoteName))}.`,
  ];
}

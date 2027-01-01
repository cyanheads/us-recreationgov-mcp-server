/**
 * @fileoverview Turns the export's CSV members into one directory generation:
 * reads each member once, derives states, agencies, kinds, and Markdown, then
 * builds the indexes and counts what the result holds and lacks.
 * @module services/directory/loader
 */

import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import type { VehiclePermit } from '../history/booking-history.js';
import { exportRejected } from './build-errors.js';
import { type FacilitySites, loadCampsites, UNNAMED } from './campsite-loader.js';
import { copyString } from './csv-parser.js';
import { type ExportTable, readTable, type TableReader, TextPool } from './export-tables.js';
import { htmlToMarkdown, mergeDescriptions, searchText } from './html-markdown.js';
import { insertInto } from './insert.js';
import {
  cleanText,
  isPhrase,
  parseAddress,
  parseDate,
  parseDurationMinutes,
  parseEffort,
  parseEmail,
  parseFlag,
  parseMiles,
  parsePhone,
  parsePoint,
  parseSteps,
  unlessNone,
} from './parse-values.js';
import {
  createSearchIndexSql,
  INDEXES_SQL,
  indexText,
  SCHEMA_VERSION,
  SEARCH_INDEXES,
  type SearchTable,
  TABLES_SQL,
} from './schema.js';
import { writeSiteColumns } from './site-columns.js';
import { type LocatedPoint, parseState, type StateLocator } from './state-locator.js';
import type {
  BuildPhase,
  CoordinatesSource,
  DirectoryCounts,
  FacilityKind,
  MemberRowCounts,
  StateSource,
} from './types.js';

/** Share of campsites that must name a facility in the export. */
const MIN_JOINED_SHARE = 0.99;

export interface LoadOptions {
  /** Called when the build moves on; `downloading` ends with the last member. */
  onPhase: (phase: BuildPhase) => void;
  /** Awaited between long steps, so timers and signals get a turn. */
  pause: () => Promise<void>;
  /** Historical vehicle permits absent from some daily exports. */
  vehiclePermits?: readonly VehiclePermit[];
  /** Reports what the export holds that the server doesn't recognize or can't place. */
  warn: (message: string, details: Record<string, unknown>) => void;
}

export interface LoadResult {
  counts: DirectoryCounts;
  memberRows: MemberRowCounts;
}

const KINDS: ReadonlyMap<string, FacilityKind> = new Map([
  ['Campground', 'campground'],
  ['Permit', 'permit'],
  ['Timed Entry', 'timed_entry'],
  ['Ticket Facility', 'ticket'],
  ['Activity Pass', 'day_pass'],
  ['Tree Permit', 'tree_permit'],
  ['Venue Reservations', 'venue'],
  ['Visitor Center', 'visitor_center'],
]);

/** Address types from the most to the least likely to say where the place is. */
const ADDRESS_TYPES = ['Physical', 'Default', 'Mailing'] as const;

/** The states and first city an entity's addresses name, by address type. */
interface AddressSummary {
  cities: Map<string, string>;
  states: Map<string, Set<string>>;
}

const pickByType = <T>(byType: Map<string, T>): T | undefined => {
  const type = ADDRESS_TYPES.find((candidate) => byType.has(candidate));
  return type === undefined ? byType.values().next().value : byType.get(type);
};

const addressStates = (summary: AddressSummary | undefined): string[] =>
  [...((summary && pickByType(summary.states)) ?? [])].sort();

interface Area {
  agency: string | null;
  /** The one state every address of the area names, when there is just one. */
  onlyState: string | undefined;
}

interface StateDecision {
  source: StateSource | null;
  states: string[];
}

/**
 * Loads every table into an empty database, inside one transaction per phase.
 *
 * @param db - A new file. The caller owns its pragmas, its checks, and publishing it.
 * @throws {McpError} `export_rejected` when a member is malformed or too few
 *   campsites name a known facility.
 */
export async function loadDirectory(
  read: TableReader,
  db: SqliteHandle,
  locator: StateLocator,
  options: LoadOptions,
): Promise<LoadResult> {
  db.exec(TABLES_SQL);
  db.exec('BEGIN');
  const loader = new DirectoryLoader(read, db, locator, options);
  await loader.loadMembers();
  options.onPhase('loading');
  await options.pause();
  const counts = loader.finishRows();
  await options.pause();
  writeSiteColumns(db);
  db.exec('COMMIT');
  options.onPhase('indexing');
  await options.pause();
  db.exec(INDEXES_SQL);
  db.exec('BEGIN');
  for (const table of Object.keys(SEARCH_INDEXES) as SearchTable[]) {
    await fillSearchIndex(db, table, loader.siteFacilities, options.pause);
  }
  db.exec('COMMIT');
  await options.pause();
  db.exec('ANALYZE');
  return { counts, memberRows: loader.memberRows };
}

/** Rows indexed between two turns of the event loop. */
const SEARCH_ROWS_PER_READ = 1_000;

/** Creates one full-text table and feeds it, with descriptions reduced to their words. */
async function fillSearchIndex(
  db: SqliteHandle,
  table: SearchTable,
  siteFacilities: ReadonlyMap<string, FacilitySites>,
  pause: LoadOptions['pause'],
): Promise<void> {
  const { columns, rowsSql } = SEARCH_INDEXES[table];
  const names = Object.keys(columns);
  db.exec(createSearchIndexSql(table));
  const select = db.prepare<{ [column: string]: number | string | null; doc: number }>(rowsSql);
  const insert = insertInto(db, table, ['rowid', ...names]);
  let last = 0;
  for (;;) {
    await pause();
    const rows = select.all(last, SEARCH_ROWS_PER_READ);
    if (rows.length === 0) break;
    for (const row of rows) {
      // Reuse the public site fields collected during the CSV pass instead of rereading every site.
      if (typeof row.facility_id === 'string') {
        const sites = siteFacilities.get(row.facility_id);
        if (sites) {
          row.site_names = [...sites.siteNames].join(' ');
          row.amenities = [...sites.amenities].join(' ');
        }
      }
      const values = names.map((column) => {
        const value = row[column] ?? null;
        if (typeof value !== 'string') return value;
        return indexText(column === 'description' ? searchText(value) : value);
      });
      insert([row.doc, ...values]);
      last = row.doc;
    }
  }
  db.exec(`INSERT INTO ${table}(${table}) VALUES ('optimize')`);
}

/** Compare maps across HTTP and HTTPS mirrors without folding path or query case. */
function mapKey(url: URL): string {
  const host = url.host.replace(/^www\./, '');
  return `${host}${url.pathname.replace(/\/$/, '')}${url.search}${url.hash}`;
}

const webLink = (url: string) => (/^https?:\/\//i.test(url) ? URL.parse(url) : null);

class DirectoryLoader {
  readonly memberRows: MemberRowCounts = {};
  readonly #read: TableReader;
  readonly #db: SqliteHandle;
  readonly #locator: StateLocator;
  readonly #options: LoadOptions;
  readonly #pool = new TextPool();

  /** Abbreviation by OrgID, and OrgID by entity. */
  readonly #agencies = new Map<string, string>();
  readonly #entityAgencies = new Map<string, string>();
  readonly #areas = new Map<string, Area>();
  readonly #facilities = new Set<string>();
  /** Dedicated maps wait until all Links rows have had first claim on their addresses. */
  readonly #maps = new Map<string, { key: string; url: string }>();
  /** Campgrounds without a point, which their sites may supply, with what else decides their state. */
  readonly #unplaced = new Map<string, { address: string[]; area: Area | undefined }>();
  siteFacilities = new Map<string, FacilitySites>();
  #campsites = 0;
  #managementSites = 0;
  #entriesWithoutFacility = 0;

  constructor(read: TableReader, db: SqliteHandle, locator: StateLocator, options: LoadOptions) {
    this.#read = read;
    this.#db = db;
    this.#locator = locator;
    this.#options = options;
  }

  async #table(table: ExportTable, onRow: Parameters<typeof readTable>[2]): Promise<void> {
    this.memberRows[table] = await readTable(this.#read, table, onRow, (ids) =>
      this.#warnOfRepeats(table, ids),
    );
  }

  #warnOfRepeats(table: ExportTable, ids: readonly string[]): void {
    this.#options.warn('Rows repeating the ID of an earlier row were left out.', { table, ids });
  }

  async loadMembers(): Promise<void> {
    await this.#loadAgencies();
    await this.#loadActivities();
    await this.#loadAreas();
    await this.#loadFacilities();
    this.#loadVehiclePermits();
    await this.#loadMembership();
    await this.#loadEntityActivities();
    await this.#loadLinks();
    await this.#loadPermitEntries();
    await this.#loadTours();
    await this.#loadCampsites();
  }

  // ── Agencies and activities ─────────────────────────────────────────

  async #loadAgencies(): Promise<void> {
    const insert = insertInto(this.#db, 'agency', ['abbreviation', 'name']);
    const agencyNames = new Set<string>();
    await this.#table('Organizations', ([id = '', name, abbreviation]) => {
      const label = cleanText(name) ?? UNNAMED;
      const key = copyString(cleanText(abbreviation) ?? label);
      // Two organizations may share an abbreviation; the first one's name stands for it.
      if (!agencyNames.has(key)) insert([key, label]);
      agencyNames.add(key);
      this.#agencies.set(copyString(id), key);
    });
    await this.#table('OrgEntities', ([entityId = '', organizationId = '']) => {
      const agency = this.#agencies.get(organizationId);
      if (agency) this.#entityAgencies.set(copyString(entityId), agency);
    });
  }

  async #loadActivities(): Promise<void> {
    const insert = insertInto(this.#db, 'activity', ['id', 'name']);
    await this.#table('Activities', ([id = '', name]) => insert([id, cleanText(name) ?? UNNAMED]));
  }

  // ── Addresses ───────────────────────────────────────────────────────

  async #loadAddresses(
    table: 'FacilityAddresses' | 'RecAreaAddresses',
  ): Promise<Map<string, AddressSummary>> {
    const summaries = new Map<string, AddressSummary>();
    const insert = insertInto(this.#db, 'address', [
      'entity_id',
      'type',
      'street',
      'city',
      'state',
      'postal_code',
      'country',
    ]);
    await this.#table(table, (row) => {
      const [entityId = '', rawType, street1, street2, street3, rawCity, first, second, country] =
        row;
      // The area export has these two columns swapped. Whichever names a state is the state.
      const state = parseState(first) ?? parseState(second);
      const published = cleanText(state && !parseState(first) ? first : second);
      // One row holds `STATE MAPPING BROKEN` here and another only dashes.
      const postalCode = published && /\d/.test(published) ? published : null;
      const street = parseAddress(street1, street2, street3);
      const city = parseAddress(rawCity);
      const type = this.#pool.keep(cleanText(rawType) ?? 'Default');
      if (!street && !city && !state && !postalCode) return;
      insert([entityId, type, street, city, state ?? null, postalCode, parseAddress(country)]);

      let summary = summaries.get(entityId);
      if (!summary) {
        summary = { cities: new Map(), states: new Map() };
        summaries.set(copyString(entityId), summary);
      }
      if (city && !summary.cities.has(type)) summary.cities.set(type, this.#pool.keep(city));
      if (state) {
        const states = summary.states.get(type);
        if (states) states.add(state);
        else summary.states.set(type, new Set([state]));
      }
    });
    return summaries;
  }

  // ── Areas ───────────────────────────────────────────────────────────

  async #loadAreas(): Promise<void> {
    const addresses = await this.#loadAddresses('RecAreaAddresses');
    const insert = insertInto(this.#db, 'area', [
      'id',
      'name',
      'agency',
      'lat',
      'lon',
      'states',
      'state_source',
      'keywords',
      'phone',
      'email',
      'email_withheld',
      'stay_limit',
      'last_updated',
      'description',
      'directions',
      'fees',
    ]);
    const insertState = insertInto(this.#db, 'area_state', ['area_id', 'state']);
    await this.#table('RecAreas', (row) => {
      const [id = '', name, lat, lon, keywords, phone, rawEmail, stay, updated, ...texts] = row;
      const [description, directions, fees, mapUrl] = texts;
      this.#rememberMap(id, mapUrl);
      const summary = addresses.get(id);
      const agency = this.#entityAgencies.get(id) ?? null;
      const point = parsePoint(lat, lon);
      const onGlobe = point && Math.abs(point.lat) <= 90 ? point : null;
      // A forest's centre point says little about its extent, so its addresses come first.
      const stated = addressStates(summary);
      const inferred = stated.length === 0 && onGlobe ? this.#locator.stateAt(onGlobe) : undefined;
      const states = inferred ? [inferred] : stated;
      const source: StateSource | null = inferred
        ? 'coordinates'
        : stated.length > 0
          ? 'address'
          : null;
      const { email, withheld } = parseEmail(rawEmail);
      insert([
        id,
        cleanText(name) ?? UNNAMED,
        agency,
        onGlobe?.lat ?? null,
        onGlobe?.lon ?? null,
        JSON.stringify(states),
        source,
        unlessNone(cleanText(keywords)),
        parsePhone(phone),
        email,
        withheld,
        cleanText(stay),
        parseDate(updated),
        htmlToMarkdown(description),
        unlessNone(htmlToMarkdown(directions)),
        htmlToMarkdown(fees),
      ]);
      for (const state of states) insertState([id, state]);
      const named = new Set([...(summary?.states.values() ?? [])].flatMap((byType) => [...byType]));
      this.#areas.set(copyString(id), {
        agency,
        onlyState: named.size === 1 ? named.values().next().value : undefined,
      });
    });
  }

  // ── Facilities ──────────────────────────────────────────────────────

  async #loadFacilities(): Promise<void> {
    const addresses = await this.#loadAddresses('FacilityAddresses');
    const insert = insertInto(this.#db, 'facility', [
      'id',
      'name',
      'kind',
      'raw_type',
      'area_id',
      'agency',
      'lat',
      'lon',
      'coord_source',
      'states',
      'state_source',
      'reservable',
      'keywords',
      'city',
      'phone',
      'email',
      'email_withheld',
      'stay_limit',
      'last_updated',
      'description',
      'directions',
      'fees',
      'accessibility',
    ]);
    const add = (row: readonly string[]) => {
      const [id = '', name, rawType = '', parentId = '', lat, lon, reservable, ...contact] = row;
      const [keywords, phone, rawEmail, stay, updated, ...texts] = contact;
      const [description, directions, fees, accessibility, adaAccess, mapUrl] = texts;
      this.#rememberMap(id, mapUrl);
      const kind = KINDS.get(rawType) ?? 'other';
      const area = this.#areas.get(parentId);
      const summary = addresses.get(id);
      const address = addressStates(summary);
      const published = parsePoint(lat, lon);
      const point = published && this.#locator.locate(published);
      const facilityId = copyString(id);
      this.#facilities.add(facilityId);
      if (!point && kind === 'campground') this.#unplaced.set(facilityId, { address, area });
      const { source, states } = decideStates(point, address, area);
      const { email, withheld } = parseEmail(rawEmail);
      const ada = cleanText(adaAccess);
      insert([
        id,
        cleanText(name) ?? UNNAMED,
        kind,
        rawType,
        area ? parentId : null,
        this.#entityAgencies.get(id) ?? area?.agency ?? null,
        point?.lat ?? null,
        point?.lon ?? null,
        point?.corrected ? ('corrected' satisfies CoordinatesSource) : null,
        JSON.stringify(states),
        source,
        parseFlag(reservable),
        unlessNone(cleanText(keywords)),
        (summary && pickByType(summary.cities)) ?? null,
        parsePhone(phone),
        email,
        withheld,
        cleanText(stay),
        parseDate(updated),
        htmlToMarkdown(description),
        unlessNone(htmlToMarkdown(directions)),
        htmlToMarkdown(fees),
        htmlToMarkdown(accessibility) ?? (ada && isPhrase(ada) ? htmlToMarkdown(ada) : null),
      ]);
    };

    await this.#table('Facilities', add);
  }

  /** The archive's parent IDs differ from RIDB's. Only a unique area name is safe to join. */
  #loadVehiclePermits(): void {
    const permits = this.#options.vehiclePermits;
    if (!permits?.length) return;
    const byName = this.#db.prepare<{ id: string }>('SELECT id FROM area WHERE name = ?');
    const agencies = new Set(this.#agencies.values());
    const insert = insertInto(this.#db, 'facility', [
      'id',
      'name',
      'kind',
      'raw_type',
      'area_id',
      'agency',
      'lat',
      'lon',
      'coord_source',
      'states',
      'state_source',
      'reservable',
      'email_withheld',
    ]);
    for (const { id, name, area, agency, point } of permits) {
      if (this.#facilities.has(id)) continue;
      const matches = area ? byName.all(area) : [];
      const parent = matches.length === 1 ? matches[0]?.id : undefined;
      const code = agency === 'USFS' ? 'FS' : agency;
      const located = point && this.#locator.locate(point);
      insert([
        id,
        name,
        'permit',
        'Vehicle Permit',
        parent ?? null,
        code && agencies.has(code) ? code : null,
        located?.lat ?? null,
        located?.lon ?? null,
        located?.corrected ? 'corrected' : null,
        JSON.stringify(located?.state ? [located.state] : []),
        located?.state ? 'coordinates' : null,
        1,
        0,
      ]);
      this.#facilities.add(id);
    }
  }

  async #loadMembership(): Promise<void> {
    const statement = this.#db.prepare(
      'INSERT INTO facility_area (facility_id, area_id) VALUES (?, ?) ON CONFLICT DO NOTHING',
    );
    await this.#table('RecAreaFacilities', ([areaId = '', facilityId = '']) => {
      if (this.#facilities.has(facilityId) && this.#areas.has(areaId)) {
        statement.run(facilityId, areaId);
      }
    });
  }

  #isKnownEntity(id: string): boolean {
    return this.#facilities.has(id) || this.#areas.has(id);
  }

  async #loadEntityActivities(): Promise<void> {
    const statement = this.#db.prepare(
      'INSERT INTO entity_activity (entity_id, activity_id) VALUES (?, ?) ON CONFLICT DO NOTHING',
    );
    await this.#table('EntityActivities', ([activityId = '', entityId = '']) => {
      if (this.#isKnownEntity(entityId)) statement.run(entityId, activityId);
    });
  }

  #rememberMap(id: string, raw = ''): void {
    const url = raw.trim();
    const parsed = webLink(url);
    if (parsed) this.#maps.set(copyString(id), { key: mapKey(parsed), url: copyString(url) });
  }

  async #loadLinks(): Promise<void> {
    const insert = insertInto(this.#db, 'link', ['entity_id', 'title', 'type', 'url']);
    const seen = new Set<string>();
    await this.#table('Links', ([entityId = '', entityType, rawType, rawTitle, rawUrl = '']) => {
      const url = rawUrl.trim();
      // Tour links are left out: 275 tour IDs are also area IDs, and only `EntityType` tells them apart.
      if (entityType !== 'Asset' || !this.#isKnownEntity(entityId)) return;
      const parsed = webLink(url);
      if (!parsed) return;
      const map = this.#maps.get(entityId);
      if (map && map.key === mapKey(parsed)) this.#maps.delete(entityId);
      const title = cleanText(rawTitle);
      const type = cleanText(rawType);
      const key = copyString(`${entityId}\n${url}\n${title}`);
      if (seen.has(key)) return;
      seen.add(key);
      // Some types are bare code numbers the export doesn't explain.
      insert([entityId, title, type && !/^\d+$/.test(type) ? type : null, url]);
    });
    for (const [id, map] of this.#maps) insert([id, null, 'Map', map.url]);
  }

  // ── Permit entries and tours ────────────────────────────────────────

  async #readAttributes(
    table: 'PermitEntranceAttributes' | 'TourAttributes',
  ): Promise<Map<string, Map<string, string>>> {
    const byEntity = new Map<string, Map<string, string>>();
    await this.#table(table, ([entityId = '', name = '', value = '']) => {
      let attributes = byEntity.get(entityId);
      if (!attributes) {
        attributes = new Map();
        byEntity.set(copyString(entityId), attributes);
      }
      attributes.set(this.#pool.keep(name), this.#pool.keep(value));
    });
    return byEntity;
  }

  async #loadPermitEntries(): Promise<void> {
    const zones = new Map<string, string>();
    await this.#table('PermitEntranceZones', ([entryId = '', zone]) => {
      const text = cleanText(zone);
      if (text) zones.set(copyString(entryId), this.#pool.keep(text));
    });
    const attributes = await this.#readAttributes('PermitEntranceAttributes');
    const insert = insertInto(this.#db, 'permit_entry', [
      'id',
      'facility_id',
      'name',
      'type',
      'zone',
      'district',
      'town',
      'lat',
      'lon',
      'description',
      'important_information',
      'directions',
      'parking',
    ]);
    await this.#table('PermitEntrances', (row) => {
      const [id = '', facilityId = '', name, type, district, town, lat, lon, description] = row;
      if (!this.#facilities.has(facilityId)) {
        this.#entriesWithoutFacility++;
        return;
      }
      const values = attributes.get(id);
      const published = parsePoint(lat, lon);
      const point = published && this.#locator.locate(published);
      insert([
        id,
        facilityId,
        cleanText(name) ?? UNNAMED,
        cleanText(type) ?? 'Entry Point',
        zones.get(id) ?? null,
        cleanText(district),
        cleanText(town),
        point?.lat ?? null,
        point?.lon ?? null,
        mergeDescriptions(
          htmlToMarkdown(description),
          unlessNone(htmlToMarkdown(values?.get('Long Description'))),
        ),
        unlessNone(htmlToMarkdown(values?.get('Important Information'))),
        unlessNone(htmlToMarkdown(values?.get('Direction'))),
        unlessNone(htmlToMarkdown(values?.get('Parking Instructions'))),
      ]);
    });
  }

  async #loadTours(): Promise<void> {
    const attributes = await this.#readAttributes('TourAttributes');
    const insert = insertInto(this.#db, 'tour', [
      'id',
      'facility_id',
      'name',
      'type',
      'duration_minutes',
      'effort',
      'effort_text',
      'distance_miles',
      'steps',
      'accessible',
      'hours_text',
      'accessibility_text',
      'description',
      'important_information',
      'amenities',
      'directions',
    ]);
    const orphans: string[] = [];
    await this.#table('Tours', (row) => {
      const [id = '', facilityId = '', name, type, duration, accessible, description] = row;
      if (!this.#facilities.has(facilityId)) {
        orphans.push(copyString(id));
        return;
      }
      const values = attributes.get(id);
      const effort = values?.get('Physical Effort');
      insert([
        id,
        facilityId,
        cleanText(name) ?? UNNAMED,
        cleanText(type) ?? 'Tour',
        parseDurationMinutes(duration),
        parseEffort(effort),
        cleanText(effort),
        parseMiles(values?.get('Distance (miles)')),
        parseSteps(values?.get('Num of Steps')),
        parseFlag(accessible),
        htmlToMarkdown(values?.get('Tour Days / Hours Description')),
        htmlToMarkdown(values?.get('Accessibility')),
        mergeDescriptions(
          htmlToMarkdown(description),
          htmlToMarkdown(values?.get('Long Description')),
        ),
        htmlToMarkdown(values?.get('Important Information')),
        htmlToMarkdown(values?.get('Amenities')),
        htmlToMarkdown(values?.get('Directions To Tour')),
      ]);
    });
    if (orphans.length > 0) {
      this.#options.warn('Tours naming a facility the export lacks were left out.', { orphans });
    }
  }

  // ── Campsites ───────────────────────────────────────────────────────

  async #loadCampsites(): Promise<void> {
    const load = await loadCampsites(
      this.#read,
      this.#db,
      (id) => this.#facilities.has(id),
      (point) => this.#locator.locate(point),
      (ids) => this.#warnOfRepeats('Campsites', ids),
    );
    this.memberRows.CampsiteAttributes = load.attributeRows;
    this.memberRows.PermittedEquipment = load.equipmentRows;
    this.memberRows.Campsites = load.campsiteRows;
    this.siteFacilities = load.facilities;
    this.#campsites = load.campsiteRows;
    this.#managementSites = load.managementSites;
    const joined = load.campsiteRows - load.orphanSites;
    if (joined < load.campsiteRows * MIN_JOINED_SHARE) {
      throw exportRejected(
        'orphan_campsites',
        `Only ${joined} of ${load.campsiteRows} campsites name a facility in the export.`,
      );
    }
    if (load.unmappedTypes.size > 0) {
      this.#options.warn('Campsite types the server does not know were stored as "other".', {
        types: Object.fromEntries(load.unmappedTypes),
      });
    }
    if (load.orphanAttributeRows + load.orphanEquipmentRows + load.orphanSites > 0) {
      this.#options.warn('Rows pointing at nothing were left out.', {
        attributeRows: load.orphanAttributeRows,
        equipmentRows: load.orphanEquipmentRows,
        campsites: load.orphanSites,
      });
    }
  }

  // ── Derived rows ────────────────────────────────────────────────────

  /** Fills what needs every member read, and counts the result. */
  finishRows(): DirectoryCounts {
    this.#placeCampgroundsFromSites();
    const setCreated = this.#db.prepare('UPDATE facility SET first_site_created = ? WHERE id = ?');
    for (const [facilityId, { firstCreated }] of this.siteFacilities) {
      if (firstCreated) setCreated.run(firstCreated, facilityId);
    }
    this.#db.exec(`
      INSERT INTO facility_area (facility_id, area_id)
        SELECT id, area_id FROM facility WHERE area_id IS NOT NULL ON CONFLICT DO NOTHING;
      INSERT INTO facility_state (facility_id, state)
        SELECT facility.id, json_each.value FROM facility, json_each(facility.states);
      UPDATE facility SET entry_count = counted.n
        FROM (SELECT facility_id, count(*) AS n FROM permit_entry GROUP BY facility_id) AS counted
        WHERE counted.facility_id = facility.id;
      UPDATE facility SET tour_count = counted.n
        FROM (SELECT facility_id, count(*) AS n FROM tour GROUP BY facility_id) AS counted
        WHERE counted.facility_id = facility.id;
      UPDATE agency SET
        facility_count = (SELECT count(*) FROM facility WHERE facility.agency = agency.abbreviation),
        area_count = (SELECT count(*) FROM area WHERE area.agency = agency.abbreviation);
      UPDATE activity SET facility_count = counted.facilities, area_count = counted.areas
        FROM (
          SELECT activity_id, count(facility.id) AS facilities, count(*) - count(facility.id) AS areas
          FROM entity_activity LEFT JOIN facility ON facility.id = entity_activity.entity_id
          GROUP BY activity_id
        ) AS counted
        WHERE counted.activity_id = activity.id;
    `);
    return this.#count();
  }

  #placeCampgroundsFromSites(): void {
    const update = this.#db.prepare(
      'UPDATE facility SET lat = ?, lon = ?, coord_source = ?, states = ?, state_source = ? WHERE id = ?',
    );
    for (const [facilityId, { address, area }] of this.#unplaced) {
      const sites = this.siteFacilities.get(facilityId);
      if (!sites || sites.located === 0) continue;
      const point = this.#locator.locate({
        lat: sites.latSum / sites.located,
        lon: sites.lonSum / sites.located,
      });
      if (!point) continue;
      const { source, states } = decideStates(point, address, area);
      update.run(
        // The export publishes six decimals; a mean has no more to say.
        Number(point.lat.toFixed(6)),
        Number(point.lon.toFixed(6)),
        'sites' satisfies CoordinatesSource,
        JSON.stringify(states),
        source,
        facilityId,
      );
    }
  }

  #count(): DirectoryCounts {
    const count = (sql: string) => this.#db.prepare<{ n: number }>(sql).get()?.n ?? 0;
    return {
      areas: count('SELECT count(*) AS n FROM area'),
      facilities: count('SELECT count(*) AS n FROM facility'),
      campgrounds: count("SELECT count(*) AS n FROM facility WHERE kind = 'campground'"),
      campgroundsWithoutCoordinates: count(
        "SELECT count(*) AS n FROM facility WHERE kind = 'campground' AND lat IS NULL",
      ),
      campgroundsWithoutSites: count(
        "SELECT count(*) AS n FROM facility WHERE kind = 'campground' AND id NOT IN (SELECT facility_id FROM campsite)",
      ),
      campsites: this.#campsites,
      managementSites: this.#managementSites,
      facilitiesWithoutState: count("SELECT count(*) AS n FROM facility WHERE states = '[]'"),
      facilitiesWithoutAgency: count('SELECT count(*) AS n FROM facility WHERE agency IS NULL'),
      permitEntries: count('SELECT count(*) AS n FROM permit_entry'),
      entriesWithoutFacility: this.#entriesWithoutFacility,
      tours: count('SELECT count(*) AS n FROM tour'),
    };
  }
}

/** The facility's states: from its point, else its addresses, else its area's single state. */
function decideStates(
  point: LocatedPoint | null,
  address: string[],
  area: Area | undefined,
): StateDecision {
  if (point?.state) return { source: 'coordinates', states: [point.state] };
  if (address.length > 0) return { source: 'address', states: address };
  // A point outside every state (an overseas cemetery) rules out the state of its parent's office.
  if (!point && area?.onlyState) return { source: 'parent_area', states: [area.onlyState] };
  return { source: null, states: [] };
}

/** Writes the `meta` rows that make a generation self-describing. */
export function writeMeta(
  db: SqliteHandle,
  meta: { counts: DirectoryCounts; etag: string; exportDate: string },
): void {
  const insert = insertInto(db, 'meta', ['key', 'value']);
  insert(['schema_version', String(SCHEMA_VERSION)]);
  insert(['etag', meta.etag]);
  insert(['export_date', meta.exportDate]);
  insert(['counts', JSON.stringify(meta.counts)]);
}

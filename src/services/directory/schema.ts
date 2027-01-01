/**
 * @fileoverview SQLite schema of one directory generation. A generation is
 * written once and then only read, so indexes and full-text tables are created
 * after the rows, and a change here means a rebuild rather than a migration.
 * @module services/directory/schema
 */

import { EQUIPMENT } from './types.js';

/** Raise on any change to the tables or to the meaning of a stored value; each version has its own folder. */
export const SCHEMA_VERSION = 4;

/** Tables, without secondary indexes. `STRICT` turns a mistyped value into a failed build. */
export const TABLES_SQL = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID;

CREATE TABLE agency (
  abbreviation TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  facility_count INTEGER NOT NULL DEFAULT 0,
  area_count INTEGER NOT NULL DEFAULT 0
) STRICT, WITHOUT ROWID;

CREATE TABLE activity (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  facility_count INTEGER NOT NULL DEFAULT 0,
  area_count INTEGER NOT NULL DEFAULT 0
) STRICT, WITHOUT ROWID;

CREATE TABLE attribute (
  name TEXT PRIMARY KEY,
  site_count INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE area (
  rowid INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  agency TEXT,
  lat REAL,
  lon REAL,
  states TEXT NOT NULL,
  state_source TEXT,
  keywords TEXT,
  phone TEXT,
  email TEXT,
  email_withheld INTEGER NOT NULL,
  stay_limit TEXT,
  last_updated TEXT,
  description TEXT,
  directions TEXT,
  fees TEXT
) STRICT;

CREATE TABLE facility (
  rowid INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  raw_type TEXT NOT NULL,
  area_id TEXT,
  agency TEXT,
  lat REAL,
  lon REAL,
  coord_source TEXT,
  states TEXT NOT NULL,
  state_source TEXT,
  reservable INTEGER NOT NULL,
  entry_count INTEGER NOT NULL DEFAULT 0,
  tour_count INTEGER NOT NULL DEFAULT 0,
  first_site_created TEXT,
  keywords TEXT,
  city TEXT,
  phone TEXT,
  email TEXT,
  email_withheld INTEGER NOT NULL,
  stay_limit TEXT,
  last_updated TEXT,
  description TEXT,
  directions TEXT,
  fees TEXT,
  accessibility TEXT
) STRICT;

CREATE TABLE facility_state (
  facility_id TEXT NOT NULL,
  state TEXT NOT NULL,
  PRIMARY KEY (facility_id, state)
) STRICT, WITHOUT ROWID;

CREATE TABLE area_state (
  area_id TEXT NOT NULL,
  state TEXT NOT NULL,
  PRIMARY KEY (area_id, state)
) STRICT, WITHOUT ROWID;

CREATE TABLE facility_area (
  facility_id TEXT NOT NULL,
  area_id TEXT NOT NULL,
  PRIMARY KEY (facility_id, area_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE entity_activity (
  entity_id TEXT NOT NULL,
  activity_id TEXT NOT NULL,
  PRIMARY KEY (entity_id, activity_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE campsite (
  rowid INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  facility_id TEXT NOT NULL,
  name TEXT NOT NULL,
  loop TEXT,
  site_type TEXT NOT NULL,
  also_types TEXT NOT NULL,
  raw_type TEXT NOT NULL,
  usage TEXT NOT NULL,
  electric INTEGER NOT NULL,
  max_amps INTEGER,
  amps TEXT NOT NULL,
  water INTEGER,
  sewer INTEGER,
  max_people INTEGER,
  required_min_people INTEGER,
  tent_pad_length_ft REAL,
  tent_pad_width_ft REAL,
  max_vehicles INTEGER,
  v_ft REAL,
  d_ft REAL,
  s_ft REAL,
  clearance_ft REAL,
  entry TEXT,
  surface TEXT,
  shade TEXT,
  water_proximity TEXT NOT NULL,
  accessible INTEGER NOT NULL,
  accessible_basis TEXT,
  pets INTEGER,
  lat REAL,
  lon REAL,
  access_ok INTEGER NOT NULL,
  list_kind TEXT NOT NULL,
  ${EQUIPMENT.map(({ column }) => `${column} REAL`).join(',\n  ')},
  attributes TEXT NOT NULL,
  equipment TEXT NOT NULL
) STRICT;

CREATE TABLE permit_entry (
  rowid INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  facility_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  zone TEXT,
  district TEXT,
  town TEXT,
  lat REAL,
  lon REAL,
  description TEXT,
  important_information TEXT,
  directions TEXT,
  parking TEXT
) STRICT;

CREATE TABLE tour (
  rowid INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  facility_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  duration_minutes INTEGER,
  effort TEXT,
  effort_text TEXT,
  distance_miles REAL,
  steps INTEGER,
  accessible INTEGER NOT NULL,
  hours_text TEXT,
  accessibility_text TEXT,
  description TEXT,
  important_information TEXT,
  amenities TEXT,
  directions TEXT
) STRICT;

CREATE TABLE address (
  entity_id TEXT NOT NULL,
  type TEXT NOT NULL,
  street TEXT,
  city TEXT,
  state TEXT,
  postal_code TEXT,
  country TEXT
) STRICT;

CREATE TABLE link (
  entity_id TEXT NOT NULL,
  title TEXT,
  type TEXT,
  url TEXT NOT NULL
) STRICT;

CREATE TABLE site_column (name TEXT PRIMARY KEY, data BLOB NOT NULL) STRICT;
`;

/** Secondary indexes. Each link table's primary key covers the other direction. */
export const INDEXES_SQL = `
CREATE INDEX campsite_facility ON campsite (facility_id, usage, site_type);
CREATE INDEX facility_point ON facility (lat, lon);
CREATE INDEX facility_kind ON facility (kind);
CREATE INDEX facility_area_id ON facility (area_id);
CREATE INDEX facility_state_state ON facility_state (state, facility_id);
CREATE INDEX area_state_state ON area_state (state, area_id);
CREATE INDEX facility_area_area ON facility_area (area_id, facility_id);
CREATE INDEX entity_activity_activity ON entity_activity (activity_id, entity_id);
CREATE INDEX permit_entry_facility ON permit_entry (facility_id);
CREATE INDEX tour_facility ON tour (facility_id);
CREATE INDEX address_entity ON address (entity_id);
CREATE INDEX link_entity ON link (entity_id);
`;

const TOKENIZER = 'porter unicode61 remove_diacritics 2';

/** One full-text table and the query that supplies its columns. */
export interface SearchIndex {
  /** Each column's weight in `bm25()`. `description` is indexed as plain text. */
  columns: Readonly<Record<string, number>>;
  /**
   * The columns that say which record this is: name, place, permit zone and kind.
   * A search puts records that hold its words here first.
   */
  identityColumns: readonly string[];
  /** The next rows as `doc` plus {@link columns}. Takes the last `doc` read and a row count. */
  rowsSql: string;
  /** The columns that name the town or district it is in. */
  townColumns: readonly string[];
}

export type SearchTable = 'area_fts' | 'entry_fts' | 'entry_rank_fts' | 'facility_fts' | 'tour_fts';

/**
 * The words for a facility's kind, which its own text may never say. The
 * tokenizer splits `tree_permit` at the underscore. Agencies call a day pass
 * "day use" more often than "day pass", a timed entry is sold as a ticket, and a
 * ticket desk sells tours when RIDB files one of its tickets as a tour.
 */
const FACILITY_KIND_SQL = `CASE facility.kind
          WHEN 'other' THEN NULL
          WHEN 'permit' THEN CASE WHEN facility.raw_type = 'Vehicle Permit' THEN 'vehicle permit' ELSE 'permit' END
          WHEN 'day_pass' THEN 'day_pass day_use'
          WHEN 'timed_entry' THEN 'timed_entry ticket'
          WHEN 'ticket' THEN 'ticket' || CASE WHEN EXISTS (
            SELECT 1 FROM tour WHERE facility_id = facility.id AND type LIKE '%tour%') THEN ' tour' ELSE '' END
          ELSE facility.kind END`;

// Keep RIDB's placeholder on the record, but never use it to identify an entry or permit.
const ZONE_SQL = "NULLIF(NULLIF(trim(permit_entry.zone), '') COLLATE NOCASE, 'Unknown')";

/** unicode61 treats private-use characters as letters. Reserve one for index-only words. */
export const INDEX_PREFIX = '\u{E000}';
/** The trailing digit keeps Porter from stemming different codes to the same word. */
export const stateToken = (code: string) => `${INDEX_PREFIX}state${code}0`;
const statesOf = (table: 'area' | 'facility') =>
  `(SELECT group_concat(printf('${stateToken('%s')}', value), ' ') FROM json_each(${table}.states)) AS state`;

/**
 * BM25 counts every indexed token in document length, even in a zero-weight
 * column. Keep a zone-free score so that publishing a zone doesn't demote
 * one of two otherwise identical entry codes.
 */
const ENTRY_TEXT: SearchIndex = {
  columns: { name: 10, district: 3, town: 2, facility_name: 2, kind: 1, description: 1, state: 0 },
  identityColumns: ['name', 'facility_name', 'kind'],
  townColumns: ['district', 'town'],
  rowsSql: `SELECT permit_entry.rowid AS doc, permit_entry.name, permit_entry.district, permit_entry.town, facility.name AS facility_name, permit_entry.description,
        ${ZONE_SQL} AS zone, 'permit ' || permit_entry.type AS kind, ${statesOf('facility')}
      FROM permit_entry JOIN facility ON facility.id = permit_entry.facility_id
      WHERE permit_entry.rowid > ? ORDER BY permit_entry.rowid LIMIT ?`,
};

/**
 * The full-text tables. They are contentless: a generation never changes, so
 * they keep the index and no copy of the text. A match's `rowid` is the `rowid`
 * of the table the index is named after, and every other column reads as null.
 */
export const SEARCH_INDEXES: Readonly<Record<SearchTable, SearchIndex>> = {
  facility_fts: {
    // Its tours and permit entries by name, since a trailhead's permit is often filed as a ticket.
    columns: {
      name: 10,
      keywords: 5,
      area_name: 3,
      city: 2,
      part_names: 2,
      site_names: 2,
      amenities: 1,
      state: 0,
      zones: 3,
      kind: 1,
      description: 1,
    },
    identityColumns: ['name', 'area_name', 'zones', 'kind'],
    townColumns: ['city'],
    rowsSql: `SELECT facility.rowid AS doc, facility.id AS facility_id, facility.name, facility.keywords, area.name AS area_name, facility.city, facility.description,
        ${FACILITY_KIND_SQL} AS kind, ${statesOf('facility')},
        (SELECT group_concat(part.name, ' ') FROM (
          SELECT name FROM tour WHERE facility_id = facility.id
          UNION SELECT name FROM permit_entry WHERE facility_id = facility.id) AS part) AS part_names,
        (SELECT group_concat(DISTINCT ${ZONE_SQL}) FROM permit_entry WHERE facility_id = facility.id) AS zones
      FROM facility LEFT JOIN area ON area.id = facility.area_id
      WHERE facility.rowid > ? ORDER BY facility.rowid LIMIT ?`,
  },
  area_fts: {
    columns: { name: 10, keywords: 5, description: 1, state: 0 },
    identityColumns: ['name'],
    townColumns: [],
    rowsSql: `SELECT rowid AS doc, name, keywords, description, ${statesOf('area')} FROM area WHERE rowid > ? ORDER BY rowid LIMIT ?`,
  },
  tour_fts: {
    columns: { name: 10, facility_name: 4, kind: 1, description: 1, state: 0 },
    identityColumns: ['name', 'facility_name', 'kind'],
    townColumns: [],
    rowsSql: `SELECT tour.rowid AS doc, tour.name, facility.name AS facility_name, tour.description,
        'tour ' || tour.type || ' ' || facility.kind AS kind, ${statesOf('facility')}
      FROM tour JOIN facility ON facility.id = tour.facility_id
      WHERE tour.rowid > ? ORDER BY tour.rowid LIMIT ?`,
  },
  entry_rank_fts: ENTRY_TEXT,
  entry_fts: {
    ...ENTRY_TEXT,
    columns: { ...ENTRY_TEXT.columns, zone: 3 },
    identityColumns: [...ENTRY_TEXT.identityColumns, 'zone'],
  },
};

/** Creates an empty full-text table. */
export const createSearchIndexSql = (table: SearchTable) =>
  `CREATE VIRTUAL TABLE ${table} USING fts5(${Object.keys(SEARCH_INDEXES[table].columns).join(', ')}, content='', tokenize='${TOKENIZER}')`;

/** Every mark RIDB and callers write for an apostrophe. The tokenizer takes U+02BB and U+02BC for letters. */
const APOSTROPHES = /[`\u{B4}\u{2BB}\u{2BC}\u{2018}\u{2019}]/gu;

/** One apostrophe for every mark, and none in a possessive: `Devil's` is `Devils`, however either is written. */
export const foldApostrophes = (text: string) =>
  text.replace(APOSTROPHES, "'").replace(/(?<=[\p{L}\p{M}])'(?=s(?![\p{L}\p{N}]))/giu, '');

/** Folded text with its words written without an apostrophe: `O'Brien` is `OBrien`. */
export const joinApostrophes = (folded: string) =>
  folded.replace(/(?<=[\p{L}\p{M}])'(?=\p{L})/gu, '');

/** Porter stems accessibility to access. Keep the original for broad searches and phrase order. */
export const ACCESSIBILITY_TOKEN = `${INDEX_PREFIX}accessible0`;
const ACCESSIBILITY = new Set([
  'accessible',
  'accessibility',
  'accessibly',
  // Whole-word variants found in the daily export.
  'accessable',
  'accesible',
  'acessable',
  'accessble',
  'accessibilty',
  'accesable',
  'accessibiliy',
  'accesibile',
  'accessibile',
  'accessbile',
]);

/** True for a whole word asking for accessibility, including RIDB misspellings. */
export const isAccessibility = (word: string) => ACCESSIBILITY.has(word.toLowerCase());

/**
 * A field as it is indexed. The tokenizer splits `O'Brien` in two, so the joined
 * form follows at the end, where it parts no words that are published together.
 */
export function indexText(text: string): string {
  const folded = foldApostrophes(text);
  const joined =
    joinApostrophes(folded) === folded
      ? []
      : folded.split(/[\s,]+/).flatMap((word) => {
          const whole = joinApostrophes(word);
          return whole === word ? [] : [whole];
        });
  const extra = [...new Set(joined)];
  for (const [word] of folded.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    if (isAccessibility(word)) extra.push(ACCESSIBILITY_TOKEN);
  }
  return extra.length ? `${folded} ${extra.join(' ')}` : folded;
}

/** A match's rank by its text, lowest first. */
export const rankSql = (table: SearchTable) =>
  `bm25(${table}, ${Object.values(SEARCH_INDEXES[table].columns).join(', ')})`;

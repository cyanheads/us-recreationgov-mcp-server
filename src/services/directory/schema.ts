/**
 * @fileoverview SQLite schema of one directory generation. A generation is
 * written once and then only read, so indexes and full-text tables are created
 * after the rows, and a change here means a rebuild rather than a migration.
 * @module services/directory/schema
 */

import { EQUIPMENT } from './types.js';

/** Raise on any change to the tables or to the meaning of a stored value; each version has its own folder. */
export const SCHEMA_VERSION = 1;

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
  max_vehicles INTEGER,
  v_ft REAL,
  d_ft REAL,
  s_ft REAL,
  clearance_ft REAL,
  entry TEXT,
  surface TEXT,
  shade TEXT,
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
  /** The columns that say which place this is. A search puts records that hold its words here first. */
  placeColumns: readonly string[];
  /** The next rows as `doc` plus {@link columns}. Takes the last `doc` read and a row count. */
  rowsSql: string;
}

export type SearchTable = 'area_fts' | 'entry_fts' | 'facility_fts' | 'tour_fts';

/**
 * The full-text tables. They are contentless: a generation never changes, so
 * they keep the index and no copy of the text. A match's `rowid` is the `rowid`
 * of the table the index is named after, and every other column reads as null.
 */
export const SEARCH_INDEXES: Readonly<Record<SearchTable, SearchIndex>> = {
  facility_fts: {
    // Its tours and permit entries by name, since a trailhead's permit is often filed as a ticket.
    columns: { name: 10, keywords: 5, area_name: 3, city: 2, part_names: 2, description: 1 },
    placeColumns: ['name', 'area_name'],
    rowsSql: `SELECT facility.rowid AS doc, facility.name, facility.keywords, area.name AS area_name, facility.city, facility.description,
        (SELECT group_concat(part.name, ' ') FROM (
          SELECT name FROM tour WHERE facility_id = facility.id
          UNION SELECT name FROM permit_entry WHERE facility_id = facility.id) AS part) AS part_names
      FROM facility LEFT JOIN area ON area.id = facility.area_id
      WHERE facility.rowid > ? ORDER BY facility.rowid LIMIT ?`,
  },
  area_fts: {
    columns: { name: 10, keywords: 5, description: 1 },
    placeColumns: ['name'],
    rowsSql:
      'SELECT rowid AS doc, name, keywords, description FROM area WHERE rowid > ? ORDER BY rowid LIMIT ?',
  },
  tour_fts: {
    columns: { name: 10, facility_name: 4, description: 1 },
    placeColumns: ['name', 'facility_name'],
    rowsSql: `SELECT tour.rowid AS doc, tour.name, facility.name AS facility_name, tour.description
      FROM tour JOIN facility ON facility.id = tour.facility_id
      WHERE tour.rowid > ? ORDER BY tour.rowid LIMIT ?`,
  },
  entry_fts: {
    columns: { name: 10, district: 3, town: 2, facility_name: 2, description: 1 },
    placeColumns: ['name', 'facility_name'],
    rowsSql: `SELECT permit_entry.rowid AS doc, permit_entry.name, permit_entry.district, permit_entry.town, facility.name AS facility_name, permit_entry.description
      FROM permit_entry JOIN facility ON facility.id = permit_entry.facility_id
      WHERE permit_entry.rowid > ? ORDER BY permit_entry.rowid LIMIT ?`,
  },
};

/** Creates an empty full-text table. */
export const createSearchIndexSql = (table: SearchTable) =>
  `CREATE VIRTUAL TABLE ${table} USING fts5(${Object.keys(SEARCH_INDEXES[table].columns).join(', ')}, content='', tokenize='${TOKENIZER}')`;

/** `Devil's` as `Devils`, so that a query finds a name whichever way either is written. */
export const foldPossessives = (text: string) =>
  text.replace(/(?<=\p{L})['\u{2018}\u{2019}](?=s(?![\p{L}\p{N}]))/giu, '');

/** A match's rank by its text, lowest first. */
export const rankSql = (table: SearchTable) =>
  `bm25(${table}, ${Object.values(SEARCH_INDEXES[table].columns).join(', ')})`;

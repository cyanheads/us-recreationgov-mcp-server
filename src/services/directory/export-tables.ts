/**
 * @fileoverview The export's CSV members: which ones a build reads, the columns
 * it needs from each, and how a member's rows are read.
 * @module services/directory/export-tables
 */

import { exportRejected } from './build-errors.js';
import { CsvParser, copyString } from './csv-parser.js';

/** Members a build reads, each with the columns it takes, in the order rows are handed over. */
export const EXPORT_TABLES = {
  Organizations: ['OrgID', 'OrgName', 'OrgAbbrevName'],
  OrgEntities: ['EntityID', 'OrgID'],
  Activities: ['ActivityID', 'ActivityName'],
  RecAreaAddresses: [
    'RecAreaID',
    'RecAreaAddressType',
    'RecAreaStreetAddress1',
    'RecAreaStreetAddress2',
    'RecAreaStreetAddress3',
    'City',
    'AddressStateCode',
    'PostalCode',
    'AddressCountryCode',
  ],
  RecAreas: [
    'RecAreaID',
    'RecAreaName',
    'RecAreaLatitude',
    'RecAreaLongitude',
    'Keywords',
    'RecAreaPhone',
    'RecAreaEmail',
    'StayLimit',
    'LastUpdatedDate',
    'RecAreaDescription',
    'RecAreaDirections',
    'RecAreaUseFeeDescription',
    'RecAreaMapURL',
  ],
  FacilityAddresses: [
    'FacilityID',
    'FacilityAddressType',
    'FacilityStreetAddress1',
    'FacilityStreetAddress2',
    'FacilityStreetAddress3',
    'City',
    'AddressStateCode',
    'PostalCode',
    'AddressCountryCode',
  ],
  Facilities: [
    'FacilityID',
    'FacilityName',
    'FacilityTypeDescription',
    'ParentRecAreaID',
    'FacilityLatitude',
    'FacilityLongitude',
    'Reservable',
    'Keywords',
    'FacilityPhone',
    'FacilityEmail',
    'StayLimit',
    'LastUpdatedDate',
    'FacilityDescription',
    'FacilityDirections',
    'FacilityUseFeeDescription',
    'FacilityAccessibilityText',
    'FacilityAdaAccess',
    'FacilityMapURL',
  ],
  RecAreaFacilities: ['RecAreaID', 'FacilityID'],
  EntityActivities: ['ActivityID', 'EntityID'],
  Links: ['EntityID', 'EntityType', 'LinkType', 'Title', 'URL'],
  PermitEntranceZones: ['PermitEntranceID', 'Zone'],
  PermitEntranceAttributes: ['EntityID', 'AttributeName', 'AttributeValue'],
  PermitEntrances: [
    'PermitEntranceID',
    'FacilityID',
    'PermitEntranceName',
    'PermitEntranceType',
    'District',
    'Town',
    'Latitude',
    'Longitude',
    'PermitEntranceDescription',
  ],
  TourAttributes: ['EntityID', 'AttributeName', 'AttributeValue'],
  Tours: [
    'TourID',
    'FacilityID',
    'TourName',
    'TourType',
    'TourDuration',
    'TourAccessible',
    'TourDescription',
  ],
  CampsiteAttributes: ['EntityID', 'AttributeName', 'AttributeValue'],
  PermittedEquipment: ['CampsiteID', 'EquipmentName', 'MaxLength'],
  Campsites: [
    'CampsiteID',
    'FacilityID',
    'CampsiteName',
    'CampsiteType',
    'TypeOfUse',
    'Loop',
    'CampsiteAccessible',
    'CampsiteLatitude',
    'CampsiteLongitude',
    'CreatedDate',
  ],
} as const satisfies Record<string, readonly string[]>;
export type ExportTable = keyof typeof EXPORT_TABLES;

/** The tables in the order the loader reads them. */
export const EXPORT_TABLE_NAMES = Object.keys(EXPORT_TABLES) as ExportTable[];

/** The archive member that holds a table. */
export const memberName = (table: ExportTable) => `${table}_API_v1.csv`;

/** Streams a table's CSV bytes. The remote export and a test's fixture both satisfy it. */
export type TableReader = (table: ExportTable) => AsyncIterable<Uint8Array>;

/** Tables whose first column is the row's own ID, so that no two rows may share one. */
const KEYED_TABLES: ReadonlySet<ExportTable> = new Set([
  'Organizations',
  'Activities',
  'RecAreas',
  'Facilities',
  'PermitEntrances',
  'Tours',
  'Campsites',
]);

/** Repeats above both of these mean a damaged export; fewer are an upstream slip. */
const TOLERATED_REPEATS = { count: 10, share: 0.01 } as const;

/**
 * Reads one table row by row. In a table keyed by ID the first row with an ID is
 * the one handed over, and a row whose ID was padded with spaces comes after the
 * rest, so that it yields to a row with the clean ID. One repeated ID must not
 * hold back every later export, so repeats are skipped and reported.
 *
 * @param onRow - Gets the columns {@link EXPORT_TABLES} lists, in that order,
 *   with IDs trimmed so that they join. The array is reused and its strings share
 *   the chunk's memory: copy what outlives the call.
 * @param onRepeats - Gets the IDs of the rows that were skipped, when there are any.
 * @returns The number of rows handed over.
 * @throws {McpError} `export_rejected` for a missing column, a ragged row, or
 *   more than a few repeated IDs.
 */
export async function readTable(
  read: TableReader,
  table: ExportTable,
  onRow: (row: readonly string[]) => void,
  onRepeats?: (ids: readonly string[]) => void,
): Promise<number> {
  const columns: readonly string[] = EXPORT_TABLES[table];
  const idPositions = columns.flatMap((column, position) =>
    column.endsWith('ID') ? [position] : [],
  );
  const seen = KEYED_TABLES.has(table) ? new Set<string>() : undefined;
  const padded: string[][] = [];
  const repeats: string[] = [];
  const handOver = (row: readonly string[]) => {
    if (seen) {
      const id = copyString(row[0] as string);
      if (seen.has(id)) {
        repeats.push(id);
        return;
      }
      seen.add(id);
    }
    onRow(row);
  };
  const parser: CsvParser = new CsvParser(
    memberName(table),
    (header) => {
      parser.select(
        columns.map((column) => {
          const index = header.indexOf(column);
          if (index === -1) {
            throw exportRejected('missing_column', `${memberName(table)} has no ${column} column.`);
          }
          return index;
        }),
      );
    },
    (row) => {
      const ownId = row[0];
      for (const position of idPositions) row[position] = (row[position] as string).trim();
      if (seen && row[0] !== ownId) padded.push(row.map(copyString));
      else handOver(row);
    },
  );
  for await (const chunk of read(table)) parser.write(chunk);
  parser.end();
  for (const row of padded) handOver(row);
  if (repeats.length > Math.max(TOLERATED_REPEATS.count, parser.rows * TOLERATED_REPEATS.share)) {
    throw exportRejected(
      'repeated_key',
      `${memberName(table)} repeats an ID on ${repeats.length} of ${parser.rows} rows.`,
    );
  }
  if (repeats.length > 0) onRepeats?.(repeats);
  return parser.rows - repeats.length;
}

/** Text at most this long is worth sharing between rows; longer text rarely repeats. */
const SHARED_TEXT_LIMIT = 24;

/** Keeps one copy of each short repeated string, such as attribute names and `Yes`. */
export class TextPool {
  readonly #texts = new Map<string, string>();

  /** A copy of `text` that shares nothing with the chunk it was sliced from. */
  keep(text: string): string {
    if (text.length > SHARED_TEXT_LIMIT) return copyString(text);
    let kept = this.#texts.get(text);
    if (kept === undefined) {
      kept = copyString(text);
      this.#texts.set(kept, kept);
    }
    return kept;
  }
}

/**
 * @fileoverview Tests for reading one table of the export: which columns come
 * out in which order, which row stands when two share an ID, and how many
 * repeats are taken for an upstream slip.
 * @module tests/services/directory/export-tables.test
 */

import { describe, expect, it } from 'vitest';
import {
  EXPORT_TABLES,
  type ExportTable,
  readTable,
  type TableReader,
} from '@/services/directory/export-tables.js';

/** Tables whose first column is the row's own ID. */
const KEYED: ExportTable[] = [
  'Organizations',
  'Activities',
  'RecAreas',
  'Facilities',
  'PermitEntrances',
  'Tours',
  'Campsites',
];

/** Rows of a table as `[first column, second column]`; the rest stay empty. */
function csvOf(table: ExportTable, rows: readonly (readonly [string, string])[]): string {
  const columns = EXPORT_TABLES[table];
  const lines = rows.map((row) => columns.map((_, position) => row[position] ?? '').join(','));
  return `${[columns.join(','), ...lines].join('\n')}\n`;
}

async function read(table: ExportTable, csv: string) {
  const reader: TableReader = async function* () {
    await Promise.resolve();
    yield Buffer.from(csv);
  };
  const rows: string[][] = [];
  const repeats: string[] = [];
  const count = await readTable(
    reader,
    table,
    (row) => rows.push([...row]),
    (ids) => repeats.push(...ids),
  );
  return { count, repeats, rows: rows.map(([first = '', second = '']) => [first, second]) };
}

/** `total` rows, the last `repeated` of which have the first row's ID. */
const withRepeats = (total: number, repeated: number) =>
  Array.from(
    { length: total },
    (_, n) => [n < total - repeated ? `${n}` : '0', `row ${n}`] as const,
  );

describe('readTable', () => {
  it('hands over the columns it needs, in its own order, from any header', async () => {
    const csv = 'Zone,Added,PermitEntranceID\nMt Whitney,x,155\n"Zone, North",y,166\n';
    expect(await read('PermitEntranceZones', csv)).toEqual({
      count: 2,
      repeats: [],
      rows: [
        ['155', 'Mt Whitney'],
        ['166', 'Zone, North'],
      ],
    });
  });

  it('trims IDs so that they join, and nothing else', async () => {
    const { rows } = await read('RecAreaFacilities', 'RecAreaID,FacilityID\n 1 ,\t2\n');
    expect(rows).toEqual([['1', '2']]);
    const tour = await read('PermitEntranceZones', 'PermitEntranceID,Zone\n 155 , North \n');
    expect(tour.rows).toEqual([['155', ' North ']]);
  });

  it('refuses a table without a column it needs, naming both', async () => {
    await expect(read('RecAreaFacilities', 'RecAreaID,Facility\n1,2\n')).rejects.toMatchObject({
      message: 'RecAreaFacilities_API_v1.csv has no FacilityID column.',
      data: { reason: 'export_rejected', check: 'missing_column' },
    });
  });
});

describe('two rows with one ID', () => {
  it.each(KEYED)('leave the first one standing in %s', async (table) => {
    const csv = csvOf(table, [
      ['7', 'first'],
      ['8', 'other'],
      ['7', 'second'],
      ['7', 'third'],
    ]);
    expect(await read(table, csv)).toEqual({
      count: 2,
      repeats: ['7', '7'],
      rows: [
        ['7', 'first'],
        ['8', 'other'],
      ],
    });
  });

  // The export of 2026-12-21 has ` AP22488`, an older copy of `AP22488`.
  it.each(KEYED)('leave the one without spaces standing in %s, wherever it is', async (table) => {
    const csv = csvOf(table, [
      [' 7', 'padded'],
      ['8 ', 'padded alone'],
      ['7', 'clean'],
      ['9', 'other'],
    ]);
    expect(await read(table, csv)).toEqual({
      count: 3,
      repeats: ['7'],
      rows: [
        ['7', 'clean'],
        ['9', 'other'],
        ['8', 'padded alone'],
      ],
    });
  });

  it('are the same ID only when they match exactly otherwise', async () => {
    const csv = csvOf('Facilities', [
      ['AP7', 'upper'],
      ['ap7', 'lower'],
      ['07', 'zero'],
      ['7', 'none'],
    ]);
    expect((await read('Facilities', csv)).count).toBe(4);
  });

  it('are ordinary in a table whose rows belong to something else', async () => {
    const others = (Object.keys(EXPORT_TABLES) as ExportTable[]).filter(
      (table) => !KEYED.includes(table),
    );
    expect(others).toHaveLength(11);
    for (const table of others) {
      const { count, repeats } = await read(table, csvOf(table, withRepeats(30, 29)));
      expect({ table, count, repeats }).toEqual({ table, count: 30, repeats: [] });
    }
  });
});

describe('repeated IDs', () => {
  const rejected = expect.objectContaining({
    data: expect.objectContaining({ reason: 'export_rejected', check: 'repeated_key' }),
  });

  it.each([
    ['10 in 11 rows', 11, 10],
    ['10 in 900, over 1%', 900, 10],
    ['20 in 2,000, exactly 1%', 2000, 20],
    ['30 in 3,000, exactly 1%', 3000, 30],
  ])('are skipped: %s', async (_what, total, repeated) => {
    const result = await read('Tours', csvOf('Tours', withRepeats(total, repeated)));
    expect(result.count).toBe(total - repeated);
    expect(result.repeats).toHaveLength(repeated);
    expect(result.rows[0]).toEqual(['0', 'row 0']);
  });

  it.each([
    ['11 in 12 rows', 12, 11],
    ['11 in 1,099, over 1%', 1099, 11],
    ['21 in 2,000, over 1%', 2000, 21],
    ['31 in 3,000, over 1%', 3000, 31],
  ])('mark a damaged export: %s', async (_what, total, repeated) => {
    await expect(read('Tours', csvOf('Tours', withRepeats(total, repeated)))).rejects.toEqual(
      rejected,
    );
  });

  it('count when they are padded too', async () => {
    const rows = [['0', 'clean'], ...withRepeats(11, 11).map(([id, name]) => [` ${id}`, name])];
    await expect(read('Tours', csvOf('Tours', rows as [string, string][]))).rejects.toEqual(
      rejected,
    );
  });
});

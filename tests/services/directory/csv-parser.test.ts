/**
 * @fileoverview Tests for the streaming CSV parser and the table reader over it:
 * chunk edges anywhere, malformed rows, and headers that change between days.
 * @module tests/services/directory/csv-parser.test
 */

import { describe, expect, it } from 'vitest';
import { CsvParser, copyString } from '@/services/directory/csv-parser.js';
import { readTable, type TableReader } from '@/services/directory/export-tables.js';

interface Parsed {
  header: readonly string[] | undefined;
  rows: string[][];
}

/** Parses the chunks, keeping a copy of each row, since the parser reuses its array. */
function parse(chunks: (string | Uint8Array)[], select?: number[]): Parsed {
  const parsed: Parsed = { header: undefined, rows: [] };
  const parser: CsvParser = new CsvParser(
    'Test.csv',
    (header) => {
      parsed.header = header;
      if (select) parser.select(select);
    },
    (row) => parsed.rows.push([...row]),
  );
  for (const chunk of chunks) parser.write(Buffer.from(chunk as string));
  parser.end();
  expect(parser.rows).toBe(parsed.rows.length);
  return parsed;
}

describe('CsvParser', () => {
  it.each([
    ['plain fields', '1,Look Rock', ['1', 'Look Rock']],
    ['empty fields', ',', ['', '']],
    ['a quoted comma', '1,"Walland, TN"', ['1', 'Walland, TN']],
    ['doubled quotes', '1,"The ""Loop"""', ['1', 'The "Loop"']],
    ['an empty quoted field', '"",1', ['', '1']],
    ['only an escaped quote', '1,""""', ['1', '"']],
    ['a line break in quotes', '1,"one\r\ntwo\n\nthree"', ['1', 'one\r\ntwo\n\nthree']],
    ['a quote inside a plain field', '1,30" tall', ['1', '30" tall']],
    ['spaces', ' 1 , x ', [' 1 ', ' x ']],
  ])('reads %s', (_what, row, fields) => {
    expect(parse([`a,b\n${row}\n`]).rows).toEqual([fields]);
  });

  it.each([
    ['\n line ends', 'a,b\n1,2\n3,4\n'],
    ['\r\n line ends', 'a,b\r\n1,2\r\n3,4\r\n'],
    ['quoted fields before \r\n', '"a","b"\r\n"1","2"\r\n"3","4"\r\n'],
    ['no line end after the last row', 'a,b\n1,2\n3,4'],
    ['a blank line at the end', 'a,b\n1,2\n3,4\n\n'],
    ['a byte order mark', `${String.fromCodePoint(0xfeff)}a,b\n1,2\n3,4\n`],
  ])('reads a file with %s', (_what, text) => {
    expect(parse([text])).toEqual({
      header: ['a', 'b'],
      rows: [
        ['1', '2'],
        ['3', '4'],
      ],
    });
  });

  it('reads the same rows wherever a chunk ends', () => {
    // Splits an escaped quote, a quoted line break, a CRLF, and characters of 2, 3, and 4 bytes.
    const bytes = Buffer.from(
      'id,name\r\n1,"Peña ""Blanca""\r\nDay\nUse"\r\n2,"",\r\n3,café – 🏕,x\r\n'
        .replace('id,name', 'id,name,note')
        .replace('Use"', 'Use",'),
    );
    const whole = [
      ['1', 'Peña "Blanca"\r\nDay\nUse', ''],
      ['2', '', ''],
      ['3', 'café – 🏕', 'x'],
    ];
    expect(parse([bytes]).rows).toEqual(whole);
    for (let cut = 1; cut < bytes.length; cut++) {
      expect(parse([bytes.subarray(0, cut), bytes.subarray(cut)]).rows, `cut at ${cut}`).toEqual(
        whole,
      );
    }
    expect(parse([...bytes].map((byte) => Uint8Array.of(byte))).rows).toEqual(whole);
  });

  it('hands over only the selected columns, in the order selected', () => {
    const text = 'a,b,c,d\n1,"2,2","3""3",4\n5,6,7,8\n';
    expect(parse([text], [2, 0]).rows).toEqual([
      ['3"3', '1'],
      ['7', '5'],
    ]);
  });

  it.each([
    ['short', 'a,b,c\n1,2,3\n4,5\n', 'row 2 has 2 fields where the header has 3'],
    ['long', 'a,b,c\n1,2,3,4\n', 'row 1 has 4 fields where the header has 3'],
    ['cut off at the end', 'a,b,c\n1,2,3\n45', 'row 2 has 1 fields where the header has 3'],
  ])('rejects a %s row, even when its missing column is not selected', (_what, text, message) => {
    expect(() => parse([text], [0])).toThrow(
      expect.objectContaining({
        message: expect.stringContaining(message),
        data: { reason: 'export_rejected', check: 'field_count' },
      }),
    );
  });

  it('rejects a short row of a single character', () => {
    expect(() => parse(['a,b\n1,2\n3\n'])).toThrow();
  });

  it.each([
    ['text after a closing quote', 'a,b\n1,"x"y\n'],
    ['a quote open at the end', 'a,b\n1,"x\n2,y\n'],
  ])('rejects %s as corrupt', (_what, text) => {
    expect(() => parse([text])).toThrow(
      expect.objectContaining({ data: { reason: 'export_corrupt' } }),
    );
  });

  it('gives up on a quote that never closes instead of holding the whole file', () => {
    const parser = new CsvParser(
      'Test.csv',
      () => {},
      () => {},
    );
    parser.write(Buffer.from('a,b\n1,"'));
    const megabyte = Buffer.alloc(1024 * 1024, 'x');
    let written = 0;
    const flood = () => {
      while (written < 64) {
        parser.write(megabyte);
        written++;
      }
    };
    expect(flood).toThrow(expect.objectContaining({ data: { reason: 'export_corrupt' } }));
    expect(written).toBeLessThan(10);
  });
});

describe('copyString', () => {
  it('returns the same text', () => {
    expect(copyString('Peña 🏕')).toBe('Peña 🏕');
    expect(copyString('')).toBe('');
  });
});

describe('readTable', () => {
  const reader = (csv: string): TableReader =>
    async function* read() {
      yield Buffer.from(csv);
    };
  const readZones = async (csv: string) => {
    const rows: string[][] = [];
    const count = await readTable(reader(csv), 'PermitEntranceZones', (row) => rows.push([...row]));
    return { count, rows };
  };

  it('hands over the columns the loader names, not the file order', async () => {
    expect(
      await readZones('PermitEntranceZoneID,PermitEntranceID,Zone\n52558,155,Whitney\n'),
    ).toEqual({
      count: 1,
      rows: [['155', 'Whitney']],
    });
  });

  it('survives a header that gains and reorders columns', async () => {
    const csv = 'Zone,Color,PermitEntranceID,PermitEntranceZoneID\nWhitney,red,155,52558\n';
    expect((await readZones(csv)).rows).toEqual([['155', 'Whitney']]);
  });

  it('accepts a table with a header and no rows', async () => {
    expect(await readZones('PermitEntranceZoneID,PermitEntranceID,Zone\n')).toEqual({
      count: 0,
      rows: [],
    });
  });

  it('rejects a header without a needed column and names it', async () => {
    await expect(
      readZones('PermitEntranceZoneID,PermitEntranceID,ZoneName\n1,2,3\n'),
    ).rejects.toMatchObject({
      message: 'PermitEntranceZones_API_v1.csv has no Zone column.',
      data: { reason: 'export_rejected', check: 'missing_column' },
    });
  });

  it('rejects a member with no content at all', async () => {
    await expect(readZones('')).rejects.toMatchObject({ data: { check: 'missing_column' } });
  });
});

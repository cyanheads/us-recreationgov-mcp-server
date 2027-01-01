/**
 * @fileoverview Tests for the maintainer script that sums a year of reservations
 * into the packaged history. Every reservation here is made up. The private
 * columns hold markers, and no output, log, or error may repeat one.
 * @module tests/scripts/build-booking-history.test
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { tempDir } from '../fixtures/temp-dir.js';
import { type ZipMember, zipArchive } from '../fixtures/zip-archive.js';
import { deflated, ScriptTree } from './script-tree.js';

/** Inputs scattered among private fields the script must never read. */
const COLUMNS = [
  'historicalreservationid',
  'ordernumber',
  'agency',
  'inventorytype',
  'facilityid',
  'customerzip',
  'customerstate',
  'startdate',
  'enddate',
  'orderdate',
  'numberofpeople',
  'nights',
  'park',
  'parentlocation',
  'facilitylatitude',
  'facilitylongitude',
  'sitetype',
  'discount',
  'totalbeforetax',
  'productid',
] as const;

/** In every private value. The rest of the value needs quotes, so a parser that mishandles them shows too. */
const MARKER = 'PRIVATE';

interface Booking {
  amount?: string;
  discount?: string;
  end: string;
  facility: string;
  /** The day it was booked or applied for. */
  order: string;
  park?: string;
  product?: string;
  site?: string;
  start: string;
  type: string;
}

const CAMPING: Booking = {
  type: 'CAMPING',
  facility: '100',
  start: '2026-05-10',
  end: '2026-05-12',
  order: '2026-04-10',
};
/** An application to a draw for a time to book. It starts when the winners could book, and has no end. */
const EARLY_ACCESS = { type: 'QUEUE_LOTTERY', end: '' } as const;

const DAY_MS = 86_400_000;
const addDays = (date: string, days: number) =>
  new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
const timestamp = (date: string) => (/^\d{4}-/.test(date) ? `${date}T19:30:00Z` : date);

/** `count` bookings, each {@link CAMPING} with the changes given for its position. */
const bookings = (
  count: number,
  changes: Partial<Booking> | ((index: number) => Partial<Booking>) = {},
): Booking[] =>
  Array.from({ length: count }, (_, index) => ({
    ...CAMPING,
    ...(typeof changes === 'function' ? changes(index) : changes),
  }));

/** The rows as the source writes them, without the columns in `without`. */
function toCsv(rows: readonly Booking[], without: readonly string[] = []): string {
  const kept = COLUMNS.filter((column) => !without.includes(column));
  const lines = rows.map(
    ({ end, facility, order, start, type, site, discount, amount, product, park }, index) => {
      const values: Partial<Record<(typeof COLUMNS)[number], string>> = {
        historicalreservationid: `${MARKER}-ID-${index}`,
        ordernumber: `"${MARKER}-ORDER-${index}, ""a""\nb"`,
        agency: 'USFS',
        inventorytype: type,
        facilityid: facility,
        customerzip: `"${MARKER}-ZIP-${index}, 9"`,
        customerstate: `${MARKER}-STATE`,
        startdate: timestamp(start),
        enddate: timestamp(end),
        orderdate: timestamp(order),
        numberofpeople: '4',
        nights: '2 days',
        park: park ?? '',
        parentlocation: 'Forest',
        facilitylatitude: '45',
        facilitylongitude: '-120',
        sitetype: site ?? '',
        discount: discount ?? '0',
        totalbeforetax: amount ?? '',
        productid: product ?? '',
      };
      return kept.map((column) => values[column]).join(',');
    },
  );
  return `${[kept.join(','), ...lines].join('\n')}\n`;
}

/** Facility names as the export's member holds them; the script needs its other columns to exist. */
const FACILITIES = readFileSync(
  new URL('../fixtures/ridb-export/Facilities_API_v1.csv', import.meta.url),
  'utf8',
);
function facilitiesCsv(names: Readonly<Record<string, string>>): string {
  const header = FACILITIES.slice(0, FACILITIES.indexOf('\n'));
  const lines = Object.entries(names).map(([id, name]) =>
    header
      .split(',')
      .map((column) => ({ FacilityID: id, FacilityName: name })[column] ?? '')
      .join(','),
  );
  return `${[header, ...lines].join('\n')}\n`;
}

interface Source {
  /** Members of the reservation archive, instead of one with `csv`. */
  members?: ZipMember[];
  names?: Readonly<Record<string, string>>;
}

/** Writes the script's input and returns its three arguments. */
function writeSource(csv: string, { members, names = { 100: 'CAMP' } }: Source = {}) {
  const folder = tempDir();
  const archive = join(folder, 'reservations.zip');
  writeFileSync(archive, zipArchive(members ?? [deflated('FY26.csv', csv)]));
  writeFileSync(join(folder, 'Facilities_API_v1.csv'), facilitiesCsv(names));
  writeFileSync(
    join(folder, 'Tours_API_v1.csv'),
    'TourID,FacilityID,TourName,TourType,TourDuration,TourAccessible,TourDescription\n5,100,Short Loop,,,,\n6,200,Wrong parent,,,,\n',
  );
  return [archive, folder, '"abc-7"'] as const;
}

const newTree = () => new ScriptTree('build-booking-history.ts', 'booking-history.json.gz');

/** Runs the script on some bookings and returns what it wrote. */
async function build(rows: readonly Booking[], source?: Source) {
  const tree = newTree();
  const printed = await tree.run(...writeSource(toCsv(rows), source));
  const history = tree.readJson() as {
    facilities: { id: string; reservations: { months: unknown[]; type: string }[] }[];
  };
  return { history, printed };
}
/** The months of one facility's one type. */
async function buildMonths(rows: readonly Booking[], names?: Source['names']) {
  const { history } = await build(rows, names && { names });
  const [facility, ...others] = history.facilities;
  if (others.length > 0 || facility?.reservations.length !== 1) throw new Error('Not one type.');
  return facility.reservations[0]?.months;
}

describe('a year of reservations', () => {
  const TREES = '0761fcb1-ebb8-11ea-895c-7e0f799b6940';
  const skipped = ['DONATION', 'INTERAGENCYPASS', 'RENTAL', 'VENUE_APPLICATION'] as const;
  const rows = [
    // A described month beside one with a booking too few.
    ...bookings(10, (n) => ({ order: `2026-04-0${n < 6 ? 1 : 2}` })),
    ...bookings(9, { start: '2026-06-10', end: '2026-06-12' }),
    // The first and last day of the fiscal year, at a facility the export lacks.
    { ...CAMPING, type: 'TICKET', facility: '500', start: '2025-10-01', order: '2025-09-01' },
    { ...CAMPING, type: 'TICKET', facility: '500', start: '2026-09-30', order: '2026-09-01' },
    // Trees are cut from the season's opening day on, and mostly bought after it.
    ...bookings(12, (n) => ({
      type: 'TREE_PERMIT',
      facility: TREES,
      start: '2025-11-15',
      end: '2025-12-24',
      order: n < 7 ? '2025-11-28' : '2025-11-10',
    })),
    // A lottery with applications in two months and no permits.
    ...bookings(11, (n) => ({
      type: 'LOTTERY_PERMIT',
      facility: '300',
      start: n < 8 ? '2026-07-04' : '2026-07-01',
      order: addDays('2026-02-01', n),
    })),
    ...bookings(9, {
      type: 'LOTTERY_PERMIT',
      facility: '300',
      start: '2026-08-01',
      order: '2026-02-02',
    }),
    // Two draws for a time to book at the campground, the later one first in the file and the
    // earlier one with an application too few, and a draw at a facility nobody booked.
    ...bookings(10, (n) => ({
      ...EARLY_ACCESS,
      start: '2026-01-02',
      order: addDays('2025-09-28', n),
    })),
    ...bookings(9, { ...EARLY_ACCESS, start: '2025-12-01', order: '2025-10-16' }),
    ...bookings(11, { ...EARLY_ACCESS, facility: '600', start: '2026-03-21', order: '2026-03-15' }),
    // Placeholders: no usable date, another year, no facility.
    ...skipped.flatMap((type) => [
      { ...CAMPING, type, facility: '900', start: '1999-01-01', order: '' },
      { ...CAMPING, type, facility: '', start: 'n/a' },
    ]),
  ];
  const [first, second] = [newTree(), newTree()];
  let printed: { stderr: string; stdout: string };

  beforeAll(async () => {
    const source = writeSource(toCsv(rows), {
      names: { 100: ' CAMP  ', 300: 'RIVER', [TREES]: '"TREES, NORTH"' },
    });
    [printed] = await Promise.all([first.spawn(...source), second.spawn(...source)]);
  });

  it('becomes counts, waits, and stays by facility, type, and month', () => {
    expect(first.readJson()).toEqual({
      fiscalYear: 2026,
      arrivalsFrom: '2025-10-01',
      arrivalsTo: '2026-09-30',
      source: { etag: 'abc-7' },
      facilities: [
        {
          id: TREES,
          name: 'TREES, NORTH',
          reservations: [
            {
              type: 'TREE_PERMIT',
              months: [
                [
                  '2025-11',
                  12,
                  null,
                  null,
                  [
                    ['2025-11-28', 7],
                    ['2025-11-10', 5],
                  ],
                ],
              ],
            },
          ],
        },
        {
          id: '100',
          name: 'CAMP',
          reservations: [
            {
              type: 'CAMPING',
              months: [
                [
                  '2026-05',
                  10,
                  [38, 38, 39, 39, 39],
                  2,
                  [
                    ['2026-04-01', 6],
                    ['2026-04-02', 4],
                  ],
                ],
                ['2026-06', 9, null, null, []],
              ],
            },
          ],
          // The applications began before the fiscal year; only the day to book has to be in it.
          earlyAccess: [
            ['2025-12-01', 9, null, null],
            ['2026-01-02', 10, '2025-09-28', '2025-10-07'],
          ],
        },
        {
          id: '300',
          name: 'RIVER',
          reservations: [],
          lottery: {
            months: [
              ['2026-07', 11, '2026-02-01', '2026-02-11'],
              ['2026-08', 9, null, null],
            ],
            dates: [
              ['2026-07-01', 3],
              ['2026-07-04', 8],
              ['2026-08-01', 9],
            ],
          },
        },
        {
          id: '500',
          reservations: [
            {
              type: 'TICKET',
              months: [
                ['2025-10', 1, null, null, []],
                ['2026-09', 1, null, null, []],
              ],
            },
          ],
        },
        {
          id: '600',
          reservations: [],
          earlyAccess: [['2026-03-21', 11, '2026-03-15', '2026-03-15']],
        },
      ],
    });
  });

  it('writes the same bytes again', () => {
    const bytes = readFileSync(first.output);
    expect(readFileSync(second.output).equals(bytes)).toBe(true);
    // Neither the time nor the machine is in the gzip header.
    expect(bytes.subarray(0, 10).toString('hex')).toMatch(/^1f8b0800000000/);
    expect(bytes[9]).toBe(255);
    expect(first.files()).toEqual(['booking-history.json.gz']);
  });

  it('tells the maintainer what went in and what was skipped', () => {
    expect(printed.stderr).toBe('');
    const lines = printed.stdout.trimEnd().split('\n');
    expect(lines[0]).toBe(
      `Wrote ${first.output}: ${readFileSync(first.output).length} bytes, fiscal year 2026`,
    );
    expect(lines).toEqual(
      expect.arrayContaining([
        '5 facilities, 2 of them not in the export',
        '5 facility, type, and month rows, 3 with a count alone',
        '1 lotteries with 3 dates',
        '2 facilities with 3 early-access draws',
        '  QUEUE_LOTTERY: 30',
        '  LOTTERY_PERMIT: 20',
        '  CAMPING: 19',
        '  TREE_PERMIT: 12',
        ...skipped.map((type) => `  ${type}: 2 (skipped)`),
      ]),
    );
  });

  it('repeats no order number, ZIP code, or other private value anywhere', () => {
    expect(toCsv(rows)).toContain(`${MARKER}-ZIP-0`);
    expect(gunzipSync(readFileSync(first.output)).toString('utf8')).not.toContain(MARKER);
    expect(`${printed.stdout}${printed.stderr}`).not.toContain(MARKER);
  });
});

describe('additional aggregates', () => {
  it('requires three supported unique modes, positive steps within five cents and no negative remainder', async () => {
    const stays = (site: string, amounts: string[], n = 10) =>
      amounts.flatMap((amount, i) =>
        bookings(n, { site, amount, end: addDays(CAMPING.start, i + 1) }),
      );
    const usual = ['14.12', '26.24', '38.41'];
    const { history } = await build([
      ...stays('YURT', usual),
      ...stays('YURT', ['15.00'], 2),
      ...stays('UNDER', usual, 9),
      ...stays('SIX', ['14.12', '26.24', '38.42']),
      ...stays('TIED', usual),
      ...stays('TIED', ['15.00']),
      ...stays('NEGATIVE', ['12', '25', '38']),
      ...stays('FLAT', ['11', '11', '11']),
      ...stays('MANAGEMENT', usual),
      ...stays('', usual),
      ...stays('FRACTION', ['14.123', '26.243', '38.363']),
      ...stays('YURT', usual).map((b) => ({ ...b, discount: '1' })),
      ...stays('YURT', usual).map((b) => ({ ...b, discount: '' })),
      ...stays('YURT', ['0', '-2', '']),
      ...bookings(12, { site: 'YURT', amount: '14.12', end: '' }),
    ]);
    expect(history.facilities[0]).toMatchObject({
      nightlyRates: [
        {
          raw_type: 'YURT',
          nightly_usd: 12.12,
          per_stay_usd: 2,
          bookings: 30,
          bookings_examined: 32,
        },
      ],
    });
  });

  it('groups ticket products by parent, suppresses thin months and excludes lottery and facility IDs', async () => {
    const { history } = await build([
      ...bookings(10, (n) => ({
        type: 'TICKET',
        product: '5',
        order: n === 0 ? '2026-04-12' : '2026-04-10',
      })),
      ...bookings(9, { type: 'TIMED_ENTRY', product: '6' }),
      ...bookings(1, { type: 'TICKET', product: '100' }),
      ...bookings(1, { type: 'TICKET', product: '' }),
      ...bookings(10, { type: 'LOTTERY_TICKET', product: '7' }),
    ]);
    expect(history.facilities[0]).toMatchObject({
      tours: [
        {
          id: '5',
          name: 'Short Loop',
          reservations: [
            {
              type: 'TICKET',
              months: [['2026-05', 10, [28, 30, 30, 30, 30], null, [['2026-04-10', 9]]]],
            },
          ],
        },
        {
          id: '6',
          reservations: [{ type: 'TIMED_ENTRY', months: [['2026-05', 9, null, null, []]] }],
        },
      ],
    });
    expect(JSON.stringify(history)).not.toContain('Wrong parent');
  });

  it('keeps consistent vehicle metadata and names without overriding the export or resolving conflicts by row order', async () => {
    const vehicle = { type: 'VEHICLE_PERMIT', park: 'Test Permit' };
    const { history } = await build([
      ...bookings(2, vehicle),
      ...bookings(2, { ...vehicle, facility: '200' }),
      ...bookings(2, (n) => ({ ...vehicle, facility: '300', park: n ? 'First' : 'Second' })),
    ]);
    expect(history.facilities[0]).toMatchObject({ name: 'CAMP' });
    expect(history.facilities[1]).toMatchObject({
      name: 'Test Permit',
      vehicle: { agency: 'USFS', area: 'Forest', point: { lat: 45, lon: -120 } },
    });
    expect(history.facilities[2]).not.toHaveProperty('name');
  });
});

describe('a month’s numbers', () => {
  it('are the waits that 10, 25, 50, 75, and 90% of bookings stayed within', async () => {
    const waits = [34, 0, 21, 1, 13, 2, 8, 3, 5, 0];
    const nights = [14, 1, 4, 1, 3, 1, 3, 2, 3, 2];
    const rows = bookings(10, (n) => ({
      order: addDays(CAMPING.start, -(waits[n] as number)),
      end: addDays(CAMPING.start, nights[n] as number),
    }));
    // In order the waits are 0 0 1 2 3 5 8 13 21 34, and the stays 1 1 1 2 2 3 3 3 4 14.
    expect(await buildMonths(rows)).toEqual([
      ['2026-05', 10, [0, 1, 3, 13, 21], 2, [['2026-05-10', 2]]],
    ]);
  });

  it('count a booking dated after its arrival as made the same day', async () => {
    const rows = bookings(10, (n) => ({ order: addDays(CAMPING.start, n < 9 ? 1 : -3) }));
    expect(await buildMonths(rows)).toEqual([
      ['2026-05', 10, [0, 0, 0, 0, 0], 2, [['2026-05-11', 9]]],
    ]);
  });

  it('name three busiest days, the earlier first in a tie, and never a day with one booking', async () => {
    const days = ['03-01', '03-01', '03-01', '02-01', '02-01', '02-01', '04-01', '04-01'];
    const orders = [...days, '01-15', '01-15', '01-20', '01-21'];
    const months = await buildMonths(bookings(12, (n) => ({ order: `2026-${orders[n]}` })));
    expect(months?.[0]).toMatchObject({
      4: [
        ['2026-02-01', 3],
        ['2026-03-01', 3],
        ['2026-01-15', 2],
      ],
    });
    const spread = await buildMonths(bookings(10, (n) => ({ order: `2026-03-1${n}` })));
    expect(spread?.[0]).toMatchObject({ 1: 10, 4: [] });
  });

  it.each([
    ['CAMPING', 2],
    ['PERMIT', 2],
    ['VEHICLE_PERMIT', 2],
    ['TICKET', null],
    ['TIMED_ENTRY', null],
    ['ACTIVITYPASS', null],
  ])('for %s give %j as the median stay', async (type, nights) => {
    expect((await buildMonths(bookings(10, { type })))?.[0]).toMatchObject({ 3: nights });
  });

  it('take the stay from the bookings that have an end date', async () => {
    const some = await buildMonths(bookings(10, (n) => ({ end: n < 3 ? '2026-05-15' : '' })));
    expect(some?.[0]).toMatchObject({ 3: 5 });
    const none = await buildMonths(bookings(10, { end: '' }));
    expect(none?.[0]).toMatchObject({ 3: null });
  });
});

describe('a lottery', () => {
  it('adds permit and ticket applications up, apart from what was issued', async () => {
    const at = { facility: '400', start: '2026-07-04' };
    const { history } = await build([
      ...bookings(5, (n) => ({
        ...at,
        type: 'LOTTERY_TICKET',
        order: n < 2 ? '2026-02-01' : '2026-03-10',
      })),
      ...bookings(6, { ...at, type: 'LOTTERY_PERMIT', order: '2026-02-15' }),
      ...bookings(3, { ...at, type: 'PERMIT' }),
    ]);
    expect(history.facilities).toEqual([
      {
        id: '400',
        reservations: [{ type: 'PERMIT', months: [['2026-07', 3, null, null, []]] }],
        lottery: {
          months: [['2026-07', 11, '2026-02-01', '2026-03-10']],
          dates: [['2026-07-04', 11]],
        },
      },
    ]);
  });
});

describe('names', () => {
  it('are left out when the export has a blank or a placeholder', async () => {
    const rows = ['1', '2', '3'].map((facility) => ({ ...CAMPING, facility }));
    const { history } = await build(rows, { names: { 1: '', 2: 'N/A', 3: 'REAL' } });
    expect(history.facilities.map((facility) => 'name' in facility)).toEqual([false, false, true]);
  });
});

describe('the script stops, and leaves the packaged file alone, for', () => {
  /** Runs it over a file that is already there; returns the failure's text. */
  async function refusal(args: readonly string[]): Promise<string> {
    const tree = newTree();
    writeFileSync(tree.output, 'the last good file');
    const error: unknown = await tree.run(...args).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    if (!(error instanceof Error)) throw new Error('The script ended without an error.');
    expect(readFileSync(tree.output, 'utf8')).toBe('the last good file');
    expect(tree.files()).toHaveLength(1);
    expect(String(error.stack)).not.toContain(MARKER);
    return error.message;
  }
  const refusalOf = (rows: readonly Booking[], source?: Source) =>
    refusal(writeSource(toCsv(rows), source));

  it.each(['inventorytype', 'facilityid', 'startdate', 'enddate', 'orderdate'])(
    'a header that lost %s',
    async (column) => {
      const args = writeSource(toCsv(bookings(10), [column]));
      expect(await refusal(args)).toBe(`The reservation file has no ${column} column.`);
    },
  );

  it('nothing when it lost the private columns', async () => {
    const tree = newTree();
    const csv = toCsv(bookings(10), ['ordernumber', 'customerzip', 'customerstate']);
    await tree.run(...writeSource(csv));
    expect(tree.readJson()).toMatchObject({ facilities: [{ id: '100' }] });
  });

  it('a row with a field too many', async () => {
    const csv = toCsv(bookings(10)).replace('USFS,CAMPING', 'USFS,,CAMPING');
    expect(await refusal(writeSource(csv))).toMatch(/row 1 has 21 fields where the header has 20/);
  });

  it.each([
    ['a private value', `${MARKER}-ZIP`],
    ['a month that doesn’t exist', '2026-13-10'],
    ['a US date', '05/10/2026'],
    // `Date.parse` rolls these over to 2 March and 1 May, so they would count for the wrong month.
    ['a day February never has', '2026-02-30'],
    ['a day April doesn’t have', '2026-04-31'],
    ['a leap day in another year', '2026-02-29'],
  ])('%s in a date column', async (_case, start) => {
    expect(await refusalOf([...bookings(9), { ...CAMPING, start }])).toBe(
      'A date column holds something else.',
    );
  });

  it('nothing for a leap day in its own year', async () => {
    const at = { start: '2028-02-29', end: '2028-03-01', order: '2028-02-01' };
    expect(await buildMonths(bookings(1, at))).toEqual([['2028-02', 1, null, null, []]]);
  });

  it.each([
    ['CAMPING', CAMPING],
    ['QUEUE_LOTTERY', { ...CAMPING, ...EARLY_ACCESS }],
  ])('a %s row without its facility, start, or order', async (type, row) => {
    for (const field of ['facility', 'start', 'order']) {
      expect(await refusalOf([...bookings(9), { ...row, [field]: '' }])).toBe(
        `A ${type} row lacks its facility, start date, or order date.`,
      );
    }
  });

  it.each([
    ['an arrival on the day before the fiscal year', { start: '2025-09-30' }],
    ['an arrival on the day after it', { start: '2026-10-01' }],
    ['early access from the day before it', { ...EARLY_ACCESS, start: '2025-09-30' }],
    ['early access from the day after it', { ...EARLY_ACCESS, start: '2026-10-01' }],
  ])('%s', async (_case, changes) => {
    expect(await refusalOf([...bookings(9), { ...CAMPING, ...changes }])).toBe(
      'Start dates fall in 2 fiscal years, not one.',
    );
  });

  it('a file with nothing but skipped rows', async () => {
    expect(await refusalOf(bookings(3, { type: 'DONATION' }))).toBe(
      'Start dates fall in 0 fiscal years, not one.',
    );
  });

  it('more than 1% of camping rows at facilities the export lacks', async () => {
    const strangers = (count: number) =>
      bookings(100, (n) => ({ facility: n < count ? '101' : '100' }));
    expect(await refusalOf(strangers(2))).toBe(
      'Only 98 of 100 camping rows name a facility in the export.',
    );
    const { history } = await build(strangers(1));
    expect(history.facilities).toHaveLength(2);
  });

  /** Applications for the Middle Fork of the Salmon, some of them for 1 July 2025. */
  const middleFork = (count: number, onJulyFirst: number) =>
    bookings(count, (n) => ({
      type: 'LOTTERY_PERMIT',
      facility: '234623',
      start: n < onJulyFirst ? '2025-07-01' : '2025-07-02',
      order: '2025-01-15',
    }));

  it.each([
    [19_770, 732],
    [19_769, 733],
  ])('fiscal year 2025 with %i and %i of the applications known for it', async (count, onDate) => {
    expect(await refusalOf(middleFork(count, onDate))).toBe(
      `Facility 234623 has ${count} applications, ${onDate} for 2025-07-01; expected 19770 and 733.`,
    );
  });

  /** Applications to the North Pines Campground draw. */
  const northPines = (count: number) =>
    bookings(count, {
      ...EARLY_ACCESS,
      facility: '232449',
      start: '2025-01-02',
      order: '2024-12-01',
    });

  it.each([0, 8_189, 8_191])(
    'fiscal year 2025 with %i of the early-access applications known for it',
    async (count) => {
      expect(await refusalOf([...middleFork(19_770, 733), ...northPines(count)])).toBe(
        `Facility 232449 has ${count} early-access applications; expected 8190.`,
      );
    },
  );

  it('nothing when fiscal year 2025 has them all', async () => {
    const { history } = await build([...middleFork(19_770, 733), ...northPines(8_190)]);
    expect(history).toMatchObject({ fiscalYear: 2025, arrivalsTo: '2025-09-30' });
  });

  const csv = toCsv(bookings(10));
  const whole = deflated('FY26.csv', csv);
  it.each<[string, ZipMember[], RegExp]>([
    ['an archive of two files', [whole, deflated('readme.txt', 'x')], /one deflated CSV/],
    ['an uncompressed file', [{ name: 'FY26.csv', data: csv }], /one deflated CSV/],
    ['an archive of none', [], /one deflated CSV/],
    ['another checksum', [{ ...whole, crc32: 1 }], /FY26\.csv doesn't match its checksum/],
    [
      'another size',
      [{ ...whole, unpackedBytes: csv.length + 1 }],
      /FY26\.csv doesn't match its checksum/,
    ],
    [
      'data cut short',
      [{ ...whole, data: (whole.data as Buffer).subarray(0, -20) }],
      /unexpected end of file/,
    ],
  ])('%s', async (_case, members, message) => {
    expect(await refusal(writeSource('', { members }))).toMatch(message);
  });

  it('an export without facilities, before it reads a reservation', async () => {
    const [archive] = writeSource(csv);
    expect(await refusal([archive, tempDir(), 'abc-7'])).toMatch(/ENOENT.*Facilities_API_v1\.csv/);
  });

  it.each([0, 1, 2])('%i arguments, naming the three it needs', async (count) => {
    expect(await refusal(writeSource(csv).slice(0, count))).toBe(
      'Usage: bun run scripts/build-booking-history.ts <reservations.zip> <export csv folder> <etag>',
    );
  });
});

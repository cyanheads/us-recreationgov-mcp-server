/**
 * @fileoverview Maintainer script: sums one fiscal year of Recreation.gov
 * reservations into `assets/booking-history.json.gz`.
 *
 * Input is a yearly "Historical Reservations" archive from
 * https://ridb.recreation.gov/download, its ETag, and a folder with the CSV
 * members of the RIDB export, which supplies facility names. The archive holds
 * customers' ZIP codes and order numbers, so only five columns are ever read
 * into a value, and nothing but counts, percentiles, and dates is written.
 *
 * The same input gives the same bytes on the same runtime.
 *
 * Usage: `bun run scripts/build-booking-history.ts <reservations.zip> <export csv folder> <etag>`
 * @module scripts/build-booking-history
 */

import { createReadStream, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, createInflateRaw } from 'node:zlib';
import { CsvParser, copyString } from '../src/services/directory/csv-parser.js';
import { memberName, readTable } from '../src/services/directory/export-tables.js';
import {
  localDataStart,
  parseCentralDirectory,
  type ZipEntry,
} from '../src/services/directory/export-zip.js';
import { cleanText } from '../src/services/directory/parse-values.js';
import {
  type BookingHistoryFile,
  BookingHistoryFileSchema,
} from '../src/services/history/booking-history.js';
import { deterministicGzip } from './_deterministic-gzip.js';

/** The only columns read. The parser steps over every other one without making a string of it. */
const COLUMNS = ['inventorytype', 'facilityid', 'startdate', 'enddate', 'orderdate'] as const;

/** Rows that aren't a visit: placeholders, donations, passes sold nationally, and venue requests. */
const SKIPPED_TYPES: ReadonlySet<string> = new Set([
  'DONATION',
  'INTERAGENCYPASS',
  'RENTAL',
  'VENUE_APPLICATION',
]);
const isLottery = (type: string) => type.startsWith('LOTTERY_');
/**
 * An application to a draw for a time slot to book in before booking opens to
 * everyone. Its start date is the day the winners could begin, not an arrival.
 */
const EARLY_ACCESS_TYPE = 'QUEUE_LOTTERY';
/** Types whose end date can be a later day. A ticket's always equals its start. */
const STAY_TYPES: ReadonlySet<string> = new Set(['CAMPING', 'PERMIT', 'VEHICLE_PERMIT']);
/** Its start date is the season's opening day, and most are bought after it. */
const SEASONAL_TYPE = 'TREE_PERMIT';

/** With fewer bookings or applications than this, a month or a draw keeps its count and nothing else. */
const MIN_DESCRIBED = 10;
const BUSIEST_DATES = 3;
const MIN_JOINED_SHARE = 0.99;
const MAX_ASSET_BYTES = 1024 * 1024;

/**
 * Totals counted independently, by fiscal year: Middle Fork of the Salmon's
 * lottery, and the draw for a time to book at North Pines Campground.
 */
const KNOWN_TOTALS: Readonly<
  Record<
    number,
    {
      earlyAccess: { applications: number; facility: string };
      lottery: { applications: number; date: string; facility: string; onDate: number };
    }
  >
> = {
  2025: {
    earlyAccess: { facility: '232449', applications: 8_190 },
    lottery: { facility: '234623', applications: 19_770, date: '2025-07-01', onDate: 733 },
  },
};

/** How often each value occurs. */
type Tally = Map<number, number>;
const add = (tally: Tally, value: number) => tally.set(value, (tally.get(value) ?? 0) + 1);
const sizeOf = (tally: Tally) => [...tally.values()].reduce((sum, count) => sum + count, 0);

/** One facility, inventory type, and arrival month. Days are counted from 1970-01-01. */
interface Cell {
  /** By booking or application day. */
  booked: Tally;
  count: number;
  leadDays: Tally;
  nights: Tally;
}

interface Totals {
  /** By facility, type, then `YYYY-MM`. A facility with nothing but early-access draws has no types. */
  cells: Map<string, Map<string, Map<string, Cell>>>;
  /** Early-access applications by facility, the day winners could book, then application day. */
  earlyAccess: Map<string, Map<number, Tally>>;
  /** Lottery applications by facility, then first-choice day. */
  lotteryDays: Map<string, Tally>;
  rowsByType: Map<string, number>;
}

const DAY_MS = 86_400_000;
const isoDate = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);
const isoMonth = (day: number) => isoDate(day).slice(0, 7);

/** Day numbers of the timestamps' date part, each distinct date parsed once. */
class DayParser {
  readonly #days = new Map<string, number>();

  /** Undefined for a blank timestamp. */
  parse(timestamp: string): number | undefined {
    if (timestamp === '') return;
    const date = timestamp.slice(0, 10);
    let day = this.#days.get(date);
    if (day === undefined) {
      day = Date.parse(`${date}T00:00:00Z`) / DAY_MS;
      // Read back, since a day that doesn't exist, such as 30 February, parses as a later one.
      if (Number.isNaN(day) || isoDate(day) !== date) {
        throw new Error('A date column holds something else.');
      }
      this.#days.set(copyString(date), day);
    }
    return day;
  }
}

function getOrAdd<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  let value = map.get(key);
  if (value === undefined) {
    value = create();
    map.set(key, value);
  }
  return value;
}

/** {@link getOrAdd} for a key cut from the file's text, copied so that it doesn't keep the whole chunk. */
const getOrAddText = <V>(map: Map<string, V>, key: string, create: () => V): V =>
  map.get(key) ?? getOrAdd(map, copyString(key), create);

/** Streams the archive's one member, inflating it, and checks its size and checksum. */
async function* readArchive(path: string): AsyncGenerator<Uint8Array> {
  const { entry, start } = await locateMember(path);
  const source = createReadStream(path, { start, end: start + entry.compressedSize - 1 });
  const inflate = createInflateRaw();
  source.once('error', (error) => inflate.destroy(error));
  let size = 0;
  let checksum = 0;
  for await (const chunk of source.pipe(inflate) as AsyncIterable<Buffer>) {
    size += chunk.length;
    checksum = crc32(chunk, checksum);
    yield chunk;
  }
  if (size !== entry.size || checksum !== entry.crc32) {
    throw new Error(`${entry.name} doesn't match its checksum.`);
  }
}

async function locateMember(path: string): Promise<{ entry: ZipEntry; start: number }> {
  const file = await open(path);
  try {
    const { size } = await file.stat();
    const tail = Buffer.alloc(Math.min(size, 64 * 1024));
    await file.read(tail, 0, tail.length, size - tail.length);
    const { entries } = parseCentralDirectory(tail, size - tail.length);
    const [entry] = entries;
    if (!entry || entries.length > 1 || entry.method !== 8) {
      throw new Error('The archive should hold one deflated CSV.');
    }
    const header = Buffer.alloc(1024);
    await file.read(header, 0, header.length, entry.localHeaderOffset);
    const start = localDataStart(header, entry.name);
    if (start === undefined) throw new Error(`${entry.name} has an oversized local header.`);
    return { entry, start: entry.localHeaderOffset + start };
  } finally {
    await file.close();
  }
}

/** Reads every reservation once and keeps only sums. */
async function sumReservations(path: string): Promise<Totals> {
  const totals: Totals = {
    cells: new Map(),
    earlyAccess: new Map(),
    lotteryDays: new Map(),
    rowsByType: new Map(),
  };
  const { cells, earlyAccess, lotteryDays, rowsByType } = totals;
  const days = new DayParser();
  const months = new Map<number, string>();

  const onRow = ([type = '', facility = '', start = '', end = '', order = '']: string[]) => {
    const seen = rowsByType.get(type);
    rowsByType.set(seen === undefined ? copyString(type) : type, (seen ?? 0) + 1);
    if (SKIPPED_TYPES.has(type)) return;
    const startDay = days.parse(start);
    const orderDay = days.parse(order);
    if (startDay === undefined || orderDay === undefined || facility === '') {
      throw new Error(`A ${type} row lacks its facility, start date, or order date.`);
    }
    const byType = getOrAddText(cells, facility, () => new Map<string, Map<string, Cell>>());
    if (type === EARLY_ACCESS_TYPE) {
      const draws = getOrAddText(earlyAccess, facility, () => new Map<number, Tally>());
      add(
        getOrAdd(draws, startDay, () => new Map()),
        orderDay,
      );
      return;
    }
    const month = getOrAdd(months, startDay, () => isoMonth(startDay));
    const byMonth = getOrAddText(byType, type, () => new Map<string, Cell>());
    const cell = getOrAdd(byMonth, month, () => ({
      count: 0,
      booked: new Map(),
      leadDays: new Map(),
      nights: new Map(),
    }));
    cell.count++;
    add(cell.booked, orderDay);
    if (isLottery(type)) {
      add(
        getOrAddText(lotteryDays, facility, () => new Map()),
        startDay,
      );
      return;
    }
    // An evening booking for the same day is already the next day in UTC.
    if (type !== SEASONAL_TYPE) add(cell.leadDays, Math.max(0, startDay - orderDay));
    const endDay = STAY_TYPES.has(type) ? days.parse(end) : undefined;
    if (endDay !== undefined) add(cell.nights, Math.max(0, endDay - startDay));
  };

  const parser: CsvParser = new CsvParser(
    'The reservation file',
    (header) => {
      parser.select(
        COLUMNS.map((column) => {
          const index = header.indexOf(column);
          if (index === -1) throw new Error(`The reservation file has no ${column} column.`);
          return index;
        }),
      );
    },
    onRow,
  );
  for await (const chunk of readArchive(path)) parser.write(chunk);
  parser.end();
  return totals;
}

/** Facility names by ID, from the export. */
async function readNames(csvFolder: string): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const read = (table: Parameters<typeof memberName>[0]) =>
    createReadStream(join(csvFolder, memberName(table)));
  await readTable(read, 'Facilities', ([id = '', name]) => {
    names.set(copyString(id), copyString(cleanText(name) ?? ''));
  });
  return names;
}

/** The smallest value that at least `share` of the tally is at or below. */
function percentile(tally: Tally, share: number): number {
  const values = [...tally].sort(([a], [b]) => a - b);
  const total = sizeOf(tally);
  let seen = 0;
  for (const [value, count] of values) {
    seen += count;
    if (seen >= share * total) return value;
  }
  throw new Error('An empty tally has no percentile.');
}

type PackedFacility = BookingHistoryFile['facilities'][number];
type PackedMonth = PackedFacility['reservations'][number]['months'][number];

function packMonth(month: string, { booked, count, leadDays, nights }: Cell): PackedMonth {
  if (count < MIN_DESCRIBED) return [month, count, null, null, []];
  const at = (share: number) => percentile(leadDays, share);
  return [
    month,
    count,
    leadDays.size > 0 ? [at(0.1), at(0.25), at(0.5), at(0.75), at(0.9)] : null,
    nights.size > 0 ? percentile(nights, 0.5) : null,
    [...booked]
      // A day with one booking isn't busy, and it would describe one person's.
      .filter(([, bookings]) => bookings > 1)
      .sort(([dayA, a], [dayB, b]) => b - a || dayA - dayB)
      .slice(0, BUSIEST_DATES)
      .map(([day, bookings]) => [isoDate(day), bookings]),
  ];
}

const byKey = <V>(map: Map<string, V>) => [...map].sort(([a], [b]) => (a < b ? -1 : 1));

function packLottery(
  byType: Map<string, Map<string, Cell>>,
  days: Tally | undefined,
): PackedFacility['lottery'] {
  if (!days) return;
  const months = new Map<string, { applications: number; first: number; last: number }>();
  for (const [type, byMonth] of byType) {
    if (!isLottery(type)) continue;
    for (const [month, { booked, count }] of byMonth) {
      const sum = getOrAdd(months, month, () => ({
        applications: 0,
        first: Infinity,
        last: -Infinity,
      }));
      sum.applications += count;
      sum.first = Math.min(sum.first, ...booked.keys());
      sum.last = Math.max(sum.last, ...booked.keys());
    }
  }
  return {
    months: byKey(months).map(([month, { applications, first, last }]) =>
      applications < MIN_DESCRIBED
        ? [month, applications, null, null]
        : [month, applications, isoDate(first), isoDate(last)],
    ),
    dates: [...days].sort(([a], [b]) => a - b).map(([day, count]) => [isoDate(day), count]),
  };
}

/** One row per draw, in date order. */
function packEarlyAccess(draws: Map<number, Tally> | undefined): PackedFacility['earlyAccess'] {
  if (!draws) return;
  return [...draws]
    .sort(([a], [b]) => a - b)
    .map(([day, applied]) => {
      const applications = sizeOf(applied);
      return applications < MIN_DESCRIBED
        ? [isoDate(day), applications, null, null]
        : [
            isoDate(day),
            applications,
            isoDate(Math.min(...applied.keys())),
            isoDate(Math.max(...applied.keys())),
          ];
    });
}

/** The one fiscal year, October to September, that every arrival and every draw's booking day falls in. */
function fiscalYearOf({ cells, earlyAccess }: Totals): number {
  const months = new Set([
    ...[...cells.values()]
      .flatMap((byType) => [...byType.values()])
      .flatMap((byMonth) => [...byMonth.keys()]),
    ...[...earlyAccess.values()].flatMap((draws) => [...draws.keys()]).map(isoMonth),
  ]);
  const years = new Set(
    [...months].map((month) => Number(month.slice(0, 4)) + (month.slice(5) >= '10' ? 1 : 0)),
  );
  const [year] = years;
  if (year === undefined || years.size > 1) {
    throw new Error(`Start dates fall in ${years.size} fiscal years, not one.`);
  }
  return year;
}

function checkTotals(
  { cells, earlyAccess, lotteryDays }: Totals,
  names: Map<string, string>,
  year: number,
) {
  let camping = 0;
  let joined = 0;
  for (const [facility, byType] of cells) {
    for (const { count } of byType.get('CAMPING')?.values() ?? []) {
      camping += count;
      if (names.has(facility)) joined += count;
    }
  }
  if (joined < camping * MIN_JOINED_SHARE) {
    throw new Error(`Only ${joined} of ${camping} camping rows name a facility in the export.`);
  }
  const known = KNOWN_TOTALS[year];
  if (!known) return;
  const { lottery } = known;
  const days: Tally = lotteryDays.get(lottery.facility) ?? new Map();
  const applications = sizeOf(days);
  const onDate = days.get(Date.parse(lottery.date) / DAY_MS) ?? 0;
  if (applications !== lottery.applications || onDate !== lottery.onDate) {
    throw new Error(
      `Facility ${lottery.facility} has ${applications} applications, ${onDate} for ${lottery.date}; expected ${lottery.applications} and ${lottery.onDate}.`,
    );
  }
  const { applications: expected, facility } = known.earlyAccess;
  const draws = [...(earlyAccess.get(facility)?.values() ?? [])];
  const drawn = draws.reduce((sum, applied) => sum + sizeOf(applied), 0);
  if (drawn !== expected) {
    throw new Error(
      `Facility ${facility} has ${drawn} early-access applications; expected ${expected}.`,
    );
  }
}

const [archive, csvFolder, etag] = process.argv.slice(2);
if (!archive || !csvFolder || !etag) {
  throw new Error(
    'Usage: bun run scripts/build-booking-history.ts <reservations.zip> <export csv folder> <etag>',
  );
}
const names = await readNames(csvFolder);
const totals = await sumReservations(archive);
const fiscalYear = fiscalYearOf(totals);
checkTotals(totals, names, fiscalYear);

// Parsing with strict objects proves that nothing but the declared keys is written.
const history = BookingHistoryFileSchema.parse({
  fiscalYear,
  arrivalsFrom: `${fiscalYear - 1}-10-01`,
  arrivalsTo: `${fiscalYear}-09-30`,
  source: { etag: etag.replaceAll('"', '') },
  facilities: byKey(totals.cells).map(([id, byType]) => ({
    id,
    ...(names.get(id) && { name: names.get(id) }),
    reservations: byKey(byType)
      .filter(([type]) => !isLottery(type))
      .map(([type, byMonth]) => ({
        type,
        months: byKey(byMonth).map(([month, cell]) => packMonth(month, cell)),
      })),
    lottery: packLottery(byType, totals.lotteryDays.get(id)),
    earlyAccess: packEarlyAccess(totals.earlyAccess.get(id)),
  })),
} satisfies BookingHistoryFile);

const bytes = deterministicGzip(JSON.stringify(history));
if (bytes.length > MAX_ASSET_BYTES) throw new Error(`The file would be ${bytes.length} bytes.`);
const output = fileURLToPath(new URL('../assets/booking-history.json.gz', import.meta.url));
writeFileSync(output, bytes);

const months = history.facilities.flatMap(({ reservations }) =>
  reservations.flatMap((row) => row.months),
);
const lotteries = history.facilities.flatMap(({ lottery }) => lottery ?? []);
const drawing = history.facilities.flatMap(({ earlyAccess }) => (earlyAccess ? [earlyAccess] : []));
console.log(
  [
    `Wrote ${output}: ${bytes.length} bytes, fiscal year ${fiscalYear}`,
    `${history.facilities.length} facilities, ${history.facilities.filter(({ name }) => !name).length} of them not in the export`,
    `${months.length} facility, type, and month rows, ${months.filter(([, count]) => count < MIN_DESCRIBED).length} with a count alone`,
    `${lotteries.length} lotteries with ${lotteries.reduce((sum, { dates }) => sum + dates.length, 0)} dates`,
    `${drawing.length} facilities with ${drawing.flat().length} early-access draws`,
    ...[...totals.rowsByType]
      .sort(([, a], [, b]) => b - a)
      .map(([type, rows]) => `  ${type}: ${rows}${SKIPPED_TYPES.has(type) ? ' (skipped)' : ''}`),
  ].join('\n'),
);

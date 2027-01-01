/**
 * @fileoverview Maintainer script: sums one fiscal year of Recreation.gov
 * reservations into `assets/booking-history.json.gz`.
 *
 * Input is a yearly "Historical Reservations" archive from
 * https://ridb.recreation.gov/download, its ETag, and a folder with the CSV
 * members of the RIDB export, which supplies facility and tour names. Only
 * COLUMNS are read into values. Keep only aggregates and facility metadata.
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
import { cleanText, parsePoint, unlessNone } from '../src/services/directory/parse-values.js';
import {
  type BookingHistoryFile,
  BookingHistoryFileSchema,
  MIN_DESCRIBED,
} from '../src/services/history/booking-history.js';
import { deterministicGzip } from './_deterministic-gzip.js';

/** The only columns read. The parser steps over every other one without making a string of it. */
const COLUMNS = [
  'inventorytype',
  'facilityid',
  'startdate',
  'enddate',
  'orderdate',
  'productid',
  'sitetype',
  'discount',
  'totalbeforetax',
  'park',
  'parentlocation',
  'agency',
  'facilitylatitude',
  'facilitylongitude',
] as const;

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

type ByType = Map<string, Map<string, Cell>>;
type ByLength = Map<number, Tally>;
interface Totals {
  /** By facility, type, then `YYYY-MM`. A facility with nothing but early-access draws has no types. */
  cells: Map<string, ByType>;
  /** Early-access applications by facility, the day winners could book, then application day. */
  earlyAccess: Map<string, Map<number, Tally>>;
  /** Lottery applications by facility, then first-choice day. */
  lotteryDays: Map<string, Tally>;
  parks: Map<string, string | null>;
  prices: Map<string, Map<string, ByLength>>;
  rowsByType: Map<string, number>;
  tours: Map<string, Map<string, ByType>>;
  vehicles: Map<string, NonNullable<PackedFacility['vehicle']>>;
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

function addBooking(types: ByType, type: string, month: string, order: number, start: number) {
  const months = getOrAddText(types, type, () => new Map<string, Cell>());
  const cell = getOrAdd(months, month, () => ({
    count: 0,
    booked: new Map(),
    leadDays: new Map(),
    nights: new Map(),
  }));
  cell.count++;
  add(cell.booked, order);
  // A same-day booking can already be the next day in UTC.
  if (!isLottery(type) && type !== SEASONAL_TYPE) add(cell.leadDays, Math.max(0, start - order));
  return cell;
}

/** Read decimal cents without rounding a fractional cent into a different total. */
function cents(value: string): number | undefined {
  const parts = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(value.trim());
  if (!parts) return;
  const amount = Number(parts[1]) * 100 + Number((parts[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(amount) ? amount : undefined;
}

/** Reads every reservation once and keeps only sums and facility metadata. */
async function sumReservations(path: string, names: Map<string, string>): Promise<Totals> {
  const totals: Totals = {
    tours: new Map(),
    prices: new Map(),
    parks: new Map(),
    vehicles: new Map(),
    cells: new Map(),
    earlyAccess: new Map(),
    lotteryDays: new Map(),
    rowsByType: new Map(),
  };
  const { cells, earlyAccess, lotteryDays, rowsByType } = totals;
  const days = new DayParser();
  const months = new Map<number, string>();

  const onRow = ([
    type = '',
    facility = '',
    start = '',
    end = '',
    order = '',
    product,
    site,
    discount = '',
    amount = '',
    park,
    parent,
    agency,
    lat,
    lon,
  ]: string[]) => {
    const seen = rowsByType.get(type);
    rowsByType.set(seen === undefined ? copyString(type) : type, (seen ?? 0) + 1);
    if (SKIPPED_TYPES.has(type)) return;
    const startDay = days.parse(start);
    const orderDay = days.parse(order);
    if (startDay === undefined || orderDay === undefined || facility === '') {
      throw new Error(`A ${type} row lacks its facility, start date, or order date.`);
    }
    const byType = getOrAddText(cells, facility, (): ByType => new Map());
    if (!names.get(facility)) {
      const name = unlessNone(cleanText(park));
      const prior = totals.parks.get(facility);
      if (name && prior === undefined) totals.parks.set(copyString(facility), copyString(name));
      else if (name && prior && prior !== name) totals.parks.set(copyString(facility), null);
    }
    if (type === 'VEHICLE_PERMIT') {
      const area = cleanText(parent);
      const code = cleanText(agency);
      const point = parsePoint(lat, lon);
      const vehicle = getOrAddText(totals.vehicles, facility, () => ({
        ...(area && { area: copyString(area) }),
        ...(code && { agency: copyString(code) }),
        ...(point && Math.abs(point.lat) <= 90 && { point }),
      }));
      if (vehicle.area !== area) delete vehicle.area;
      if (vehicle.agency !== code) delete vehicle.agency;
      if (vehicle.point?.lat !== point?.lat || vehicle.point?.lon !== point?.lon)
        delete vehicle.point;
    }
    if (type === EARLY_ACCESS_TYPE) {
      const draws = getOrAddText(earlyAccess, facility, () => new Map<number, Tally>());
      add(
        getOrAdd(draws, startDay, () => new Map()),
        orderDay,
      );
      return;
    }
    const month = getOrAdd(months, startDay, () => isoMonth(startDay));
    const cell = addBooking(byType, type, month, orderDay, startDay);
    if (isLottery(type)) {
      add(
        getOrAddText(lotteryDays, facility, () => new Map()),
        startDay,
      );
      return;
    }
    if (type === 'TICKET' || type === 'TIMED_ENTRY') {
      const id = cleanText(product);
      if (id && id !== facility) {
        const tours = getOrAddText(totals.tours, facility, () => new Map<string, ByType>());
        addBooking(
          getOrAddText(tours, id, () => new Map()),
          type,
          month,
          orderDay,
          startDay,
        );
      }
    }
    const endDay = STAY_TYPES.has(type) ? days.parse(end) : undefined;
    if (endDay === undefined) return;
    const nights = Math.max(0, endDay - startDay);
    add(cell.nights, nights);
    if (type !== 'CAMPING' || nights < 1 || nights > 3 || cents(discount) !== 0) return;
    const raw = cleanText(site);
    const total = cents(amount);
    if (!raw || raw === 'MANAGEMENT' || !total) return;
    const prices = getOrAddText(totals.prices, facility, () => new Map<string, ByLength>());
    const byLength = getOrAddText(prices, raw, () => new Map());
    add(
      getOrAdd(byLength, nights, () => new Map()),
      total,
    );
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

/** Facility names by ID and tour names with their parent facility, from the export. */
async function readNames(csvFolder: string) {
  const names = new Map<string, string>();
  const read = (table: Parameters<typeof memberName>[0]) =>
    createReadStream(join(csvFolder, memberName(table)));
  await readTable(read, 'Facilities', ([id = '', name]) => {
    names.set(copyString(id), copyString(cleanText(name) ?? ''));
  });
  const tourNames = new Map<string, { facility: string; name: string }>();
  await readTable(read, 'Tours', ([id = '', facility = '', raw]) => {
    const name = cleanText(raw);
    if (name)
      tourNames.set(copyString(id), { facility: copyString(facility), name: copyString(name) });
  });
  return { names, tourNames };
}

/** Sort once per tally. Each share returns the smallest value that covers it. */
function percentiles(tally: Tally) {
  if (!tally.size) return;
  const values = [...tally].sort(([a], [b]) => a - b);
  const total = sizeOf(tally);
  return (share: number): number => {
    let seen = 0;
    for (const [value, count] of values) {
      seen += count;
      if (seen >= share * total) return value;
    }
    throw new Error('The requested percentile exceeds the tally.');
  };
}

type PackedFacility = BookingHistoryFile['facilities'][number];
type PackedMonth = PackedFacility['reservations'][number]['months'][number];

function packMonth(month: string, { booked, count, leadDays, nights }: Cell): PackedMonth {
  if (count < MIN_DESCRIBED) return [month, count, null, null, []];
  const at = percentiles(leadDays);
  return [
    month,
    count,
    at ? [at(0.1), at(0.25), at(0.5), at(0.75), at(0.9)] : null,
    percentiles(nights)?.(0.5) ?? null,
    [...booked]
      // A day with one booking isn't busy, and it would describe one person's.
      .filter(([, bookings]) => bookings > 1)
      .sort(([dayA, a], [dayB, b]) => b - a || dayA - dayB)
      .slice(0, BUSIEST_DATES)
      .map(([day, bookings]) => [isoDate(day), bookings]),
  ];
}

const byKey = <V>(map: Map<string, V>) => [...map].sort(([a], [b]) => (a < b ? -1 : 1));

function packReservations(byType: ByType): PackedFacility['reservations'] {
  return byKey(byType)
    .filter(([type]) => !isLottery(type))
    .map(([type, byMonth]) => ({
      type,
      months: byKey(byMonth).map(([month, cell]) => packMonth(month, cell)),
    }));
}

function mode(tally: Tally | undefined) {
  if (!tally) return;
  const examined = sizeOf(tally);
  if (examined < MIN_DESCRIBED) return;
  const [first, second] = [...tally].sort((a, b) => b[1] - a[1]);
  if (!first || first[1] === second?.[1]) return;
  return { total: first[0], bookings: first[1], examined };
}

function packRates(prices: Map<string, ByLength> | undefined): PackedFacility['nightlyRates'] {
  if (!prices) return;
  const rows = byKey(prices).flatMap(([raw_type, byLength]) => {
    const [one, two, three] = [1, 2, 3].map((n) => mode(byLength.get(n)));
    if (!one || !two || !three) return [];
    const first = two.total - one.total;
    const second = three.total - two.total;
    const fixed = one.total - first;
    if (first <= 0 || second <= 0 || fixed < 0 || Math.abs(first - second) > 5) return [];
    return [
      {
        raw_type,
        nightly_usd: first / 100,
        per_stay_usd: fixed / 100,
        bookings: one.bookings + two.bookings + three.bookings,
        bookings_examined: one.examined + two.examined + three.examined,
      },
    ];
  });
  return rows.length ? rows : undefined;
}

function packLottery(byType: ByType, days: Tally | undefined): PackedFacility['lottery'] {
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
const { names, tourNames } = await readNames(csvFolder);
const totals = await sumReservations(archive, names);
const fiscalYear = fiscalYearOf(totals);
checkTotals(totals, names, fiscalYear);

// Parsing with strict objects proves that nothing but the declared keys is written.
const history = BookingHistoryFileSchema.parse({
  fiscalYear,
  arrivalsFrom: `${fiscalYear - 1}-10-01`,
  arrivalsTo: `${fiscalYear}-09-30`,
  source: { etag: etag.replaceAll('"', '') },
  facilities: byKey(totals.cells).map(([id, byType]) => {
    const tours = totals.tours.get(id);
    return {
      id,
      name: names.get(id) || totals.parks.get(id) || undefined,
      vehicle: totals.vehicles.get(id),
      nightlyRates: packRates(totals.prices.get(id)),
      reservations: packReservations(byType),
      tours:
        tours &&
        byKey(tours).map(([product, types]) => {
          const match = tourNames.get(product);
          return {
            id: product,
            name: match?.facility === id ? match.name : undefined,
            reservations: packReservations(types),
          };
        }),
      lottery: packLottery(byType, totals.lotteryDays.get(id)),
      earlyAccess: packEarlyAccess(totals.earlyAccess.get(id)),
    };
  }),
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
    `${history.facilities.length} facilities, ${history.facilities.filter(({ id }) => !names.has(id)).length} of them not in the export`,
    `${months.length} facility, type, and month rows, ${months.filter(([, count]) => count < MIN_DESCRIBED).length} with a count alone`,
    `${lotteries.length} lotteries with ${lotteries.reduce((sum, { dates }) => sum + dates.length, 0)} dates`,
    `${drawing.length} facilities with ${drawing.flat().length} early-access draws`,
    ...[...totals.rowsByType]
      .sort(([, a], [, b]) => b - a)
      .map(([type, rows]) => `  ${type}: ${rows}${SKIPPED_TYPES.has(type) ? ' (skipped)' : ''}`),
  ].join('\n'),
);

/**
 * @fileoverview Tests for the two data files the package ships, read here as
 * plain JSON, past the code that serves them. The booking history was summed
 * from a file that also holds customers' ZIP codes and order numbers, so every
 * key, every string, and every number in it is checked for what it may be.
 * @module tests/assets/packaged-assets.test
 */

import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { STATES, StateBoundariesSchema } from '@/services/directory/state-locator.js';
import {
  type BookingHistoryFile,
  BookingHistoryFileSchema,
} from '@/services/history/booking-history.js';

const readAsset = (name: string): unknown =>
  JSON.parse(
    gunzipSync(readFileSync(new URL(`../../assets/${name}`, import.meta.url))).toString('utf8'),
  );

/** Every object key in a JSON value, at any depth. */
function keysOf(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) keysOf(item, keys);
  else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      keys.add(key);
      keysOf(item, keys);
    }
  }
  return keys;
}

const sum = (counts: readonly number[]) => counts.reduce((total, count) => total + count, 0);

describe('assets/booking-history.json.gz', () => {
  const raw = readAsset('booking-history.json.gz');
  const history = raw as BookingHistoryFile;
  const { facilities } = history;
  const tours = facilities.flatMap(({ tours }) => tours ?? []);
  const rates = facilities.flatMap(({ nightlyRates }) => nightlyRates ?? []);
  const monthlyRows = ({
    id,
    reservations,
  }: Pick<(typeof facilities)[number], 'id' | 'reservations'>) =>
    reservations.flatMap(({ type, months }) =>
      months.map(([month, bookings, lead, nights, busiest]) => ({
        at: `${id} ${type} ${month}`,
        bookings,
        busiest,
        lead,
        month,
        nights,
        type,
      })),
    );
  const rows = facilities.flatMap(monthlyRows);
  const tourRows = tours.flatMap(monthlyRows);
  const allRows = [...rows, ...tourRows];
  const lotteries = facilities.flatMap(({ id, lottery }) => (lottery ? [{ id, ...lottery }] : []));
  const facility = (id: string) => {
    const found = facilities.find((row) => row.id === id);
    if (!found) throw new Error(`The file has no ${id}.`);
    return found;
  };
  /** Bookings per month of a facility's one inventory type. */
  const bookings = (id: string) => {
    const [only, ...others] = facility(id).reservations;
    if (!only || others.length > 0) throw new Error(`${id} has not one type.`);
    return { type: only.type, months: only.months.map(([month, count]) => [month, count]) };
  };

  it('is what its schema describes, with nothing left over', () => {
    // Node's own comparison, since `toEqual` takes seconds over 32,000 rows on a busy machine.
    expect(isDeepStrictEqual(BookingHistoryFileSchema.parse(raw), raw)).toBe(true);
    expect([...keysOf(raw)].sort()).toEqual([
      'agency',
      'area',
      'arrivalsFrom',
      'arrivalsTo',
      'bookings',
      'bookings_examined',
      'dates',
      'earlyAccess',
      'etag',
      'facilities',
      'fiscalYear',
      'id',
      'lat',
      'lon',
      'lottery',
      'months',
      'name',
      'nightlyRates',
      'nightly_usd',
      'per_stay_usd',
      'point',
      'raw_type',
      'reservations',
      'source',
      'tours',
      'type',
      'vehicle',
    ]);
  });

  it('covers fiscal year 2025 with the row counts the design states', () => {
    expect(history).toMatchObject({
      fiscalYear: 2025,
      arrivalsFrom: '2024-10-01',
      arrivalsTo: '2025-09-30',
    });
    expect(rows).toHaveLength(32_060);
    expect(rows.filter(({ bookings }) => bookings < 10)).toHaveLength(9_694);
    expect(tours).toHaveLength(332);
    expect(tourRows).toHaveLength(1_703);
    expect(tourRows.filter(({ bookings }) => bookings < 10)).toHaveLength(320);
    expect(rates).toHaveLength(2_983);
    expect(lotteries).toHaveLength(39);
    expect(sum(lotteries.map(({ dates }) => dates.length))).toBe(4_157);
    expect(new Set(facilities.map(({ id }) => id)).size).toBe(facilities.length);
  });

  it('has the Enchantments lottery with its permits', () => {
    expect(facility('233273').lottery?.months).toEqual([
      ['2024-10', 1_877, '2024-02-15', '2024-03-01'],
      ['2025-05', 954, '2025-02-15', '2025-03-02'],
      ['2025-06', 4_260, '2025-02-15', '2025-03-02'],
      ['2025-07', 11_920, '2025-02-15', '2025-03-02'],
      ['2025-08', 12_214, '2025-02-15', '2025-03-02'],
      ['2025-09', 6_626, '2025-02-15', '2025-03-02'],
    ]);
    expect(bookings('233273')).toEqual({
      type: 'PERMIT',
      months: [
        ['2024-10', 753],
        ['2025-05', 524],
        ['2025-06', 865],
        ['2025-07', 767],
        ['2025-08', 774],
        ['2025-09', 773],
      ],
    });
  });

  it.each([
    ['232147', 'PINEGROVE', 'CAMPING', 1_512],
    ['234640', 'MAMMOTH CAVE NATIONAL PARK TOURS', 'TICKET', 176_928],
  ])('has %s, %s, with every booking', (id, name, type, total) => {
    const { months, type: only } = bookings(id);
    expect(facility(id).name).toBe(name);
    expect(only).toBe(type);
    expect(sum(months.map(([, count]) => count as number))).toBe(total);
    expect(facility(id).lottery).toBeUndefined();
  });

  it('has the Middle Fork of the Salmon and Rogue River lotteries, the second without permits', () => {
    const middleFork = facility('234623').lottery;
    expect(sum((middleFork?.dates ?? []).map(([, count]) => count))).toBe(19_770);
    expect(middleFork?.dates.find(([date]) => date === '2025-07-01')?.[1]).toBe(733);
    const rogueRiver = facility('251982');
    expect(rogueRiver.reservations).toEqual([]);
    expect(sum((rogueRiver.lottery?.dates ?? []).map(([, count]) => count))).toBe(10_585);
  });

  it('has every early-access draw of the year, as counted from the source by another program', () => {
    const drawn = facilities.flatMap(({ earlyAccess, id }) =>
      earlyAccess ? [[id, earlyAccess] as const] : [],
    );
    expect(Object.fromEntries(drawn)).toEqual({
      // North Pines Campground
      '232449': [['2025-01-02', 8_190, '2024-11-25', '2024-12-15']],
      // Mount Rainier
      '4675317': [['2025-03-21', 18_845, '2025-02-10', '2025-03-04']],
      // Glacier
      '4675321': [
        ['2025-03-05', 374, '2025-03-01', '2025-03-02'],
        ['2025-03-21', 6_620, '2025-03-15', '2025-03-16'],
      ],
      // North Cascades
      '4675322': [['2025-03-24', 13_198, '2025-03-03', '2025-03-15']],
      // Yellowstone
      '4675323': [['2025-04-01', 3_895, '2025-03-01', '2025-03-21']],
      // Grand Canyon, every month
      '4675337': [
        ['2024-10-04', 242, '2024-09-16', '2024-10-01'],
        ['2024-11-04', 1_021, '2024-10-16', '2024-11-01'],
        ['2024-12-04', 1_641, '2024-11-16', '2024-12-01'],
        ['2025-01-06', 3_663, '2024-12-16', '2025-01-01'],
        ['2025-02-04', 1_652, '2025-01-16', '2025-02-01'],
        ['2025-03-04', 364, '2025-02-16', '2025-03-01'],
        ['2025-04-04', 470, '2025-03-16', '2025-04-01'],
        ['2025-05-05', 2_568, '2025-04-16', '2025-05-01'],
        ['2025-06-04', 4_911, '2025-05-16', '2025-06-01'],
        ['2025-07-04', 1_759, '2025-06-16', '2025-07-01'],
        ['2025-08-04', 351, '2025-07-16', '2025-08-01'],
        ['2025-09-03', 225, '2025-08-15', '2025-09-01'],
      ],
    });
  });

  it('holds no string that could be a ZIP code or an order number', () => {
    /** RIDB's four kinds of ID; the oldest facilities have five digits, as a ZIP code does. */
    const facilityId = /^(?:\d{5,8}|(?:AP|TP|VR)\d{2,7}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/;
    expect(facilities.filter(({ id }) => !facilityId.test(id))).toEqual([]);
    // The archive names the five-digit vehicle permit omitted from the daily export.
    expect(facility('74048').name).toBe('National Forests in Florida OHV Trails');
    expect(facilities.every(({ name }) => name)).toBe(true);
    expect(tours.every(({ id }) => /^(?:\d{2,4}|\d{8})$/.test(id))).toBe(true);
    expect([...new Set(tourRows.map(({ type }) => type))].sort()).toEqual([
      'TICKET',
      'TIMED_ENTRY',
    ]);
    const labels = [
      ...facilities.flatMap(({ name, vehicle }) => [name, vehicle?.area, vehicle?.agency]),
      ...tours.map(({ name }) => name),
      ...rates.map(({ raw_type }) => raw_type),
    ];
    expect(labels.some((label) => /\d{5}/.test(label ?? ''))).toBe(false);
    expect([...new Set(rows.map(({ type }) => type))].sort()).toEqual([
      'ACTIVITYPASS',
      'CAMPING',
      'PERMIT',
      'TICKET',
      'TIMED_ENTRY',
      'TREE_PERMIT',
      'VEHICLE_PERMIT',
      'VENUE_RESERVATIONS',
    ]);
    // An archive uploaded in parts: a digest and the number of parts.
    expect(history.source.etag).toMatch(/^[\da-f]{32}-\d+$/);
  });

  it('keeps prices to whole cents and sample sizes within camping totals', () => {
    expect(
      rates.every(
        ({ bookings, bookings_examined, nightly_usd, per_stay_usd }) =>
          bookings_examined >= 30 &&
          bookings <= bookings_examined &&
          [nightly_usd, per_stay_usd].every((usd) => usd === Math.round(usd * 100) / 100),
      ),
    ).toBe(true);
    for (const { nightlyRates, reservations } of facilities) {
      if (!nightlyRates) continue;
      const camping = reservations.find(({ type }) => type === 'CAMPING');
      if (!camping) throw new Error('Rates without camping bookings.');
      expect(sum(nightlyRates.map((row) => row.bookings_examined))).toBeLessThanOrEqual(
        sum(camping.months.map(([, count]) => count)),
      );
    }
  });

  it('keeps booking counts, waits and stays within their bounds', () => {
    const odd = allRows.filter(({ bookings, busiest, lead, nights }) => {
      const counts = busiest.map(([, count]) => count);
      return (
        sum(counts) > bookings ||
        counts.some((count, index) => count < 2 || count > (counts[index - 1] ?? Infinity)) ||
        (lead ?? []).some((days, index, all) => days > 730 || days < (all[index - 1] ?? 0)) ||
        (nights ?? 0) > 400
      );
    });
    expect(odd.map(({ at }) => at)).toEqual([]);
    const unequal = lotteries.filter(
      ({ dates, months }) =>
        sum(dates.map(([, count]) => count)) !== sum(months.map(([, count]) => count)),
    );
    expect(unequal.map(({ id }) => id)).toEqual([]);
  });

  it('says nothing but the count for a month with fewer than 10 bookings', () => {
    const described = allRows.filter(
      ({ bookings, busiest, lead, nights }) =>
        bookings < 10 && (lead !== null || nights !== null || busiest.length > 0),
    );
    expect(described.map(({ at }) => at)).toEqual([]);
    const dated = lotteries.flatMap(({ id, months }) =>
      months.filter(([, count, first, last]) => count < 10 && (first !== null || last !== null))
        .length > 0
        ? [id]
        : [],
    );
    expect(dated).toEqual([]);
  });

  it('has lead times for all but tree permits, and nights for stays alone', () => {
    const typesWhere = (matches: (row: (typeof rows)[number]) => boolean) =>
      [
        ...new Set(
          allRows.filter((row) => row.bookings >= 10 && matches(row)).map(({ type }) => type),
        ),
      ].sort();
    expect(typesWhere(({ lead }) => lead === null)).toEqual(['TREE_PERMIT']);
    expect(typesWhere(({ nights }) => nights !== null)).toEqual([
      'CAMPING',
      'PERMIT',
      'VEHICLE_PERMIT',
    ]);
  });

  it('has no arrival outside the fiscal year', () => {
    const { arrivalsFrom, arrivalsTo } = history;
    const outside = [
      ...allRows.map(({ month }) => month),
      ...lotteries.flatMap(({ months }) => months.map(([month]) => month)),
    ].filter((month) => month < arrivalsFrom.slice(0, 7) || month > arrivalsTo.slice(0, 7));
    expect(outside).toEqual([]);
    const dates = lotteries.flatMap((lottery) => lottery.dates.map(([date]) => date));
    expect(dates.filter((date) => date < arrivalsFrom || date > arrivalsTo)).toEqual([]);
  });
});

describe('assets/us-states.json.gz', () => {
  const raw = readAsset('us-states.json.gz');
  const boundaries = StateBoundariesSchema.parse(raw);

  it('is what its schema describes, with nothing left over', () => {
    expect(boundaries).toEqual(raw);
    expect([...keysOf(raw)].sort()).toEqual(['code', 'rings', 'scale', 'source', 'states']);
  });

  it('is the 2025 Census file at four decimals, with 50 states, DC, and five territories', () => {
    expect(boundaries.source).toBe(
      'US Census Bureau cartographic boundary file cb_2025_us_state_5m',
    );
    expect(boundaries.scale).toBe(10_000);
    expect(boundaries.states).toHaveLength(56);
    expect(boundaries.states.map(({ code }) => code)).toEqual(STATES.map(({ code }) => code));
  });

  it('holds closed rings of points on the globe', () => {
    const broken = boundaries.states.flatMap(({ code, rings }) =>
      rings.flatMap((deltas, index) => {
        const points: [number, number][] = [];
        for (let i = 0; i < deltas.length; i += 2) {
          const [x, y] = points.at(-1) ?? [0, 0];
          points.push([x + (deltas[i] as number), y + (deltas[i + 1] as number)]);
        }
        const isClosed = String(points[0]) === String(points.at(-1));
        const isPlaced = points.every(
          ([x, y]) => Math.abs(x) <= 180 * 10_000 && y > -15 * 10_000 && y < 72 * 10_000,
        );
        return deltas.length % 2 === 0 && points.length >= 4 && isClosed && isPlaced
          ? []
          : [`${code} ring ${index}`];
      }),
    );
    expect(broken).toEqual([]);
  });
});

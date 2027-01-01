/**
 * @fileoverview Tests for `recreation_get_booking_history` over the packaged
 * history of fiscal year 2025, with and without a directory. Expected counts are
 * the monthly totals the source file adds up to; the ones too many to write out
 * are read here from the packaged file itself, past the code under test. Every
 * successful call also checks `content[]` against `structuredContent`; see
 * `harness.ts`.
 * @module tests/tools/get-booking-history.tool.test
 */

import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { z } from '@cyanheads/mcp-ts-core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { findFacilitiesTool } from '@/mcp-server/tools/definitions/find-facilities.tool.js';
import { getBookingHistoryTool } from '@/mcp-server/tools/definitions/get-booking-history.tool.js';
import { getFacilitiesTool } from '@/mcp-server/tools/definitions/get-facilities.tool.js';
import { closeStore } from '@/services/directory/directory-store.js';
import { tempDir } from '../fixtures/temp-dir.js';
import {
  addCampgrounds,
  appendRows,
  call,
  factsOf,
  fail,
  freezeClock,
  openStoreOn,
  publishPages,
  records,
  useDirectory,
} from './harness.js';
import { REAL_PAGES, withMoreRecords } from './more-records.js';

type Input = z.input<typeof getBookingHistoryTool.input>;

const read = (input: Input) => call(getBookingHistoryTool, input);
/** The one facility of an answer. */
async function readOne(facilityId: string, input: Partial<Input> = {}) {
  const { data, text } = await read({ facility_ids: [facilityId], ...input });
  const [facility] = data.facilities;
  if (!facility || data.facilities.length > 1) throw new Error(`Not one facility: ${facilityId}`);
  return { data, facility, text };
}
const noticeOf = async (input: Input) => (await read(input)).data.notice ?? '';

const PINEGROVE = '232147';
const ADVANCED_LOTTERY = '233273';
const ZION_SUBWAY = '4251917';
/** The Wave, drawn every day. */
const COYOTE_BUTTES = '4251909';
/** Drawn for two days a year apart, so ten of its months have no row. */
const TWO_DAY_LOTTERY = '5171717';
const DAILY_LOTTERY = '445863';
const ROGUE_RIVER = '251982';
const MAMMOTH_CAVE = '234640';
const LONG_MEADOW = '10314707';
const LOST_MEADOW = '10404057';
const MCCOY_CREEK = '239049';
const COCONINO_TREES = '0761fcb1-ebb8-11ea-895c-7e0f799b6940';
/** Zion Mystery Canyon: 4 applications for December 2024, and no permit rows for it. */
const MYSTERY_CANYON = '4251916';
/** A vehicle permit booked in fiscal year 2025 that the export lacks. */
const VEHICLE_PERMIT = '250848';
/** One early-access draw, for a campground. */
const NORTH_PINES = '232449';
/** Two early-access draws. */
const GLACIER = '4675321';
/** An early-access draw a month. */
const GRAND_CANYON = '4675337';
/** A ticket lottery that has no page on 2026-12-22. */
const FLOYD_COLLINS = '10112438';

const facilityRow = (
  FacilityID: string,
  FacilityName: string,
  FacilityTypeDescription: string,
) => ({
  FacilityID,
  FacilityName,
  FacilityTypeDescription,
  FacilityLatitude: '0',
  FacilityLongitude: '0',
  Reservable: 'true',
  Enabled: 'true',
});
/** Facilities the fixture lacks, by their published names and types. */
const LOTTERY_FACILITIES = [
  facilityRow(NORTH_PINES, 'North Pines Campground', 'Campground'),
  facilityRow(GLACIER, 'Glacier National Park Wilderness Permits', 'Permit'),
  facilityRow(GRAND_CANYON, 'Grand Canyon National Park Backcountry Permits', 'Permit'),
  facilityRow(MYSTERY_CANYON, 'Zion Mystery Canyon Seasonal Lottery', 'Permit'),
  facilityRow(
    FLOYD_COLLINS,
    'Mammoth Cave National Park Floyd Collins History Tour',
    'Ticket Facility',
  ),
];

const SMALL_COUNT_NOTICE = 'A month with under 10 bookings gives only its count.';
const RATE_NOTICE =
  'Nightly and per-stay amounts are estimates before tax for the whole fiscal year. Totals can include cancellations and do not identify individual fees or current or seasonal prices.';
const WITHHELD_NOTICE =
  'For a lottery month or early-access draw with fewer than 10 applications, the first and last application dates are withheld.';
const ISSUED_NOTICE =
  'permits_issued includes walk-ups and rebooked cancellations, so applications divided by permits compares months but is not a chance of winning.';
const NO_APPLICATIONS_NOTICE =
  "Nobody put the dates in dates_without_applications first, or they weren't offered; the source doesn't say which. A month asked for without a by_month row has no applications on record.";
const EARLY_ACCESS_NOTICE =
  'An early-access lottery gives a time to book, not a permit or a site; bookings made then are counted in reservations.';
/** Where to find this year's window, for facilities that have a page. */
const windowNotice = (labels: string) =>
  `These lottery windows are from fiscal year 2025; check the current window on the booking page: booking_url for ${labels}.`;
const ADVANCED_LABEL = `"Enchantment Permit Area Advanced Lottery" (${ADVANCED_LOTTERY})`;
const ROGUE_RIVER_LABEL = `"Rogue River Wild Section" (${ROGUE_RIVER})`;
const NORTH_PINES_LABEL = `"North Pines Campground" (${NORTH_PINES})`;
const FLOYD_COLLINS_LABEL = `"Mammoth Cave National Park Floyd Collins History Tour" (${FLOYD_COLLINS})`;
const TREE_NOTICE =
  'For Christmas tree permits, month is when the season opened and busiest_booking_dates is when they sold; most sell after the opening day, so there are no lead_days.';

/** The packaged file as it is on disk: rows are arrays, with the count second. */
interface Packed {
  facilities: {
    id: string;
    lottery?: { dates: [date: string, count: number][]; months: [month: string, count: number][] };
    reservations: { months: [month: string, count: number, ...unknown[]][]; type: string }[];
  }[];
}
const packed = JSON.parse(
  gunzipSync(
    readFileSync(new URL('../../assets/booking-history.json.gz', import.meta.url)),
  ).toString('utf8'),
) as Packed;
function packedFacility(id: string) {
  const facility = packed.facilities.find((row) => row.id === id);
  if (!facility) throw new Error(`The packaged file has no ${id}.`);
  return facility;
}
/** Dates of one month, `YYYY-MM`, by day. */
const daysOf = (month: string, days: readonly number[]) =>
  days.map((day) => `${month}-${String(day).padStart(2, '0')}`);
const oneTo = (last: number) => Array.from({ length: last }, (_, i) => i + 1);
const sum = (counts: readonly number[]) => counts.reduce((total, count) => total + count, 0);
/** First-choice dates of a lottery, sorted by `compare`, ties in date order. */
const packedDates = (id: string, compare: (a: number, b: number) => number = () => 0) =>
  [...(packedFacility(id).lottery?.dates ?? [])]
    .sort(([a, m], [b, n]) => compare(m, n) || a.localeCompare(b))
    .map(([date, applications]) => ({ date, applications }));

describe('recreation_get_booking_history', () => {
  const directory = useDirectory(withMoreRecords({ Facilities: appendRows(LOTTERY_FACILITIES) }));

  it('reads a campground’s bookings by arrival month', async () => {
    const { data, facility, text } = await readOne(PINEGROVE);
    expect(data).toMatchObject({
      fiscal_year: 2025,
      arrivals_from: '2024-10-01',
      arrivals_to: '2025-09-30',
      attribution: 'Data Source: Recreation.gov, https://www.recreation.gov',
      data_as_of: '2026-12-21',
    });
    expect(facility).toMatchObject({
      facility_id: PINEGROVE,
      name: 'PINEGROVE',
      found: true,
      booking_url: 'https://www.recreation.gov/camping/campgrounds/232147',
    });
    expect(facility.reservations.map(({ bookings, month }) => [month, bookings])).toEqual([
      ['2024-10', 118],
      ['2025-05', 265],
      ['2025-06', 335],
      ['2025-07', 276],
      ['2025-08', 256],
      ['2025-09', 262],
    ]);
    expect(facility.reservations[0]).toEqual({
      inventory_type: 'CAMPING',
      month: '2024-10',
      bookings: 118,
      lead_days: { p10: 3, p25: 7, p50: 29, p75: 73, p90: 136 },
      busiest_booking_dates: [
        { date: '2024-10-01', bookings: 7 },
        { date: '2024-09-29', bookings: 6 },
        { date: '2024-09-30', bookings: 5 },
      ],
      median_nights: 3,
    });
    // It holds no lottery of either kind, and there is nothing to warn of.
    expect(facility).not.toHaveProperty('lottery');
    expect(facility).not.toHaveProperty('early_access_lotteries');
    expect(data).not.toHaveProperty('next_offset');
    expect(data).not.toHaveProperty('notice');

    expect(text).toContain('**Fiscal year:** 2025 · **Arrivals from:** 2024-10-01');
    expect(factsOf(records(text)[0] ?? '')).toMatchObject({
      'Facility ID': PINEGROVE,
      Found: 'yes',
      'Months with bookings': '6',
      'Booking page':
        '[https://www.recreation.gov/camping/campgrounds/232147](<https://www.recreation.gov/camping/campgrounds/232147>)',
    });
    expect(text).toContain(
      '| CAMPING | 2024-10 | 118 | 3 | 7 | 29 | 73 | 136 | 3 | 2024-10-01 (7), 2024-09-29 (6), 2024-09-30 (5) |',
    );
  });

  it.each([
    [PINEGROVE, 1_512],
    [MAMMOTH_CAVE, 176_928],
    [ADVANCED_LOTTERY, 4_456],
  ])('adds up to the packaged file’s total for %s, and so does its record', async (id, total) => {
    const { facility } = await readOne(id);
    expect(sum(facility.reservations.map(({ bookings }) => bookings))).toBe(total);
    const months = packedFacility(id).reservations.flatMap((row) => row.months);
    expect(sum(months.map(([, count]) => count))).toBe(total);
    const { data } = await call(getFacilitiesTool, { facility_ids: [id], sections: ['contact'] });
    expect(data.facilities[0]?.bookings_fy).toBe(total);
  });

  it('keeps June desk totals in a mixed request past the last lottery page', async () => {
    const { data } = await read({
      facility_ids: [MAMMOTH_CAVE, ADVANCED_LOTTERY, '232123'],
      arrival_months: [6],
      limit: 1,
      offset: 100,
      order: 'fewest',
    });
    expect(data.facilities[0]?.reservations).toMatchObject([
      { month: '2025-06', bookings: 24158, lead_days: { p50: 3, p90: 29 } },
    ]);
    expect(data.facilities[1]?.lottery?.by_date).toEqual([]);
    expect(data.next_offset).toBeUndefined();
  });

  it('reads a ticket desk without a length of stay', async () => {
    const { facility, text } = await readOne(MAMMOTH_CAVE);
    expect(facility.reservations).toHaveLength(12);
    for (const row of facility.reservations) {
      expect(row.inventory_type).toBe('TICKET');
      expect(row.busiest_booking_dates).toHaveLength(3);
      expect(row).not.toHaveProperty('median_nights');
    }
    const [october] = facility.reservations;
    expect(october?.lead_days).toEqual({ p10: 0, p25: 0, p50: 3, p75: 14, p90: 35 });
    expect(text).toContain('| TICKET | 2024-10 | 16756 | 0 | 0 | 3 | 14 | 35 | – |');
  });

  it('gives only the count under 10 bookings', async () => {
    const { data, facility, text } = await readOne(LONG_MEADOW);
    expect(facility.reservations).toEqual([
      { inventory_type: 'CAMPING', month: '2025-07', bookings: 1 },
    ]);
    expect(text).toContain('| CAMPING | 2025-07 | 1 | – | – | – | – | – | – | – |');
    expect(data.notice).toBe(SMALL_COUNT_NOTICE);
  });

  it('says when a tree permit’s season opened and when it sold, never a lead time', async () => {
    const { data, facility } = await readOne(COCONINO_TREES);
    expect(facility.reservations).toEqual([
      {
        inventory_type: 'TREE_PERMIT',
        month: '2024-11',
        bookings: 1_307,
        busiest_booking_dates: [{ date: '2024-11-14', bookings: 1_306 }],
      },
    ]);
    expect(data.notice).toBe(TREE_NOTICE);
  });

  it('uses the historical name for a vehicle permit absent from the export', async () => {
    const { data, facility, text } = await readOne(VEHICLE_PERMIT);
    expect(facility).toMatchObject({ facility_id: VEHICLE_PERMIT, found: true });
    expect(facility.name).toBe('Clear Creek Management Area');
    // Without its kind no path can be built, and no page list has been read.
    expect(facility).not.toHaveProperty('booking_url');
    expect(facility.reservations).toHaveLength(12);
    expect(sum(facility.reservations.map(({ bookings }) => bookings))).toBe(2_265);
    // A median of 0 nights is a value, not a gap.
    expect(facility.reservations[0]).toMatchObject({
      inventory_type: 'VEHICLE_PERMIT',
      median_nights: 0,
    });
    expect(text).toContain('### Clear Creek Management Area\n');
    expect(data).not.toHaveProperty('notice');
  });

  describe('a lottery', () => {
    it('sets applications beside the permits issued, month by month', async () => {
      const { data, facility, text } = await readOne(ADVANCED_LOTTERY);
      expect(facility.lottery?.applications).toBe(37_851);
      // The design's table.
      expect(facility.lottery?.by_month).toEqual(
        [
          ['2024-10', 1_877, 753, '2024-02-15', '2024-03-01', daysOf('2024-10', [30, 31])],
          // The permit season opens on May 15.
          ['2025-05', 954, 524, '2025-02-15', '2025-03-02', daysOf('2025-05', oneTo(14))],
          ['2025-06', 4_260, 865, '2025-02-15', '2025-03-02'],
          ['2025-07', 11_920, 767, '2025-02-15', '2025-03-02'],
          ['2025-08', 12_214, 774, '2025-02-15', '2025-03-02'],
          ['2025-09', 6_626, 773, '2025-02-15', '2025-03-02'],
        ].map(([month, applications, permits_issued, first_applied, last_applied, without]) => ({
          month,
          applications,
          permits_issued,
          first_applied,
          last_applied,
          dates_without_applications: without,
        })),
      );
      expect(facility.lottery?.by_date_total).toBe(168);
      expect(facility.lottery?.by_date).toHaveLength(25);
      expect(facility.lottery?.by_date[0]).toEqual({ date: '2024-10-01', applications: 191 });
      expect(data.next_offset).toBe(25);
      expect(data.notice).toBe(
        `${ISSUED_NOTICE} ${NO_APPLICATIONS_NOTICE} ${windowNotice(ADVANCED_LABEL)}`,
      );
      expect(text).toContain('**Lottery applications in the fiscal year:** 37851');
      expect(text).toContain(
        '| 2024-10 | 1877 | 753 | 2024-02-15 | 2024-03-01 | 2024-10-30, 2024-10-31 |',
      );
      expect(text).toContain('| 2025-06 | 4260 | 865 | 2025-02-15 | 2025-03-02 | – |');
      expect(text).toContain('**Lottery dates:** 168 · **Shown:** 25');
      expect(text).toContain('**Next offset of lottery dates:** 25');
    });

    it('leaves permits out, never 0, when the source has none', async () => {
      const { data, facility, text } = await readOne(ROGUE_RIVER);
      expect(facility).toMatchObject({ name: 'Rogue River Wild Section', reservations: [] });
      expect(facility.lottery).toMatchObject({ applications: 10_585, by_date_total: 153 });
      expect(facility.lottery?.by_month).toHaveLength(6);
      expect(facility.lottery?.by_month[0]).toEqual({
        month: '2024-10',
        applications: 124,
        first_applied: '2023-12-01',
        last_applied: '2024-02-01',
        // The 15th has one application.
        dates_without_applications: daysOf('2024-10', [14, ...oneTo(31).slice(15)]),
      });
      for (const month of facility.lottery?.by_month ?? []) {
        expect(month).not.toHaveProperty('permits_issued');
      }
      expect(data.notice).toBe(
        `The reservation file has no permit rows for ${ROGUE_RIVER_LABEL} in these months, so permits_issued is absent. ${NO_APPLICATIONS_NOTICE} ${windowNotice(ROGUE_RIVER_LABEL)}`,
      );
      expect(text).toContain('| 2024-10 | 124 | – | 2023-12-01 | 2024-02-01 | 2024-10-14, ');
      expect(factsOf(records(text)[0] ?? '')).toMatchObject({ 'Months with bookings': '0' });
    });

    it('explains withheld dates once for the returned months, independently of bookings and paging', async () => {
      const facility_ids = [FLOYD_COLLINS, '300008'];
      const { data, text } = await read({ facility_ids, arrival_months: [3, 4], offset: 500 });
      expect(data.notice).toContain(SMALL_COUNT_NOTICE);
      expect(data.notice?.split(WITHHELD_NOTICE)).toHaveLength(2);
      expect(text.split(WITHHELD_NOTICE)).toHaveLength(2);
      expect(await noticeOf({ facility_ids: ['300008'], arrival_months: [5] })).not.toContain(
        WITHHELD_NOTICE,
      );
    });

    it('gives only the count under 10 applications', async () => {
      const { data, facility } = await readOne(MYSTERY_CANYON, { arrival_months: [12] });
      expect(facility.lottery?.by_month).toEqual([
        {
          month: '2024-12',
          applications: 4,
          // All but the 8th, 13th, 15th, and 21st.
          dates_without_applications: daysOf(
            '2024-12',
            oneTo(31).filter((day) => ![8, 13, 15, 21].includes(day)),
          ),
        },
      ]);
      expect(data.notice).toContain('so permits_issued is absent.');
      expect(data.notice).not.toContain('walk-ups');
    });

    it('explains the permits of one beside the lack of them at another', async () => {
      // Mystery Canyon has permit rows for October, though none for December.
      const notice = await noticeOf({
        facility_ids: [ADVANCED_LOTTERY, ROGUE_RIVER, MYSTERY_CANYON],
        arrival_months: [10, 12],
      });
      expect(notice).toBe(
        `${ISSUED_NOTICE} The reservation file has no permit rows for ${ROGUE_RIVER_LABEL} in these months, so permits_issued is absent. ${NO_APPLICATIONS_NOTICE} ${WITHHELD_NOTICE} ${windowNotice(`${ADVANCED_LABEL}, ${ROGUE_RIVER_LABEL}, and "Zion Mystery Canyon Seasonal Lottery" (${MYSTERY_CANYON})`)}`,
      );
    });
  });

  describe('dates nobody put first', () => {
    const withoutOf = async (facilityId: string, input: Partial<Input> = {}) => {
      const { facility } = await readOne(facilityId, input);
      return (facility.lottery?.by_month ?? []).flatMap(
        ({ dates_without_applications: dates }) => dates ?? [],
      );
    };
    /** Last day of each month; the year's February is 2025's. */
    const LAST_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    const SUBWAY_FEBRUARY = daysOf('2025-02', [3, 4, 6, 18, 23, 25, 26]);

    it('are listed with their month, on both surfaces, and never as rows of 0', async () => {
      const { data, facility, text } = await readOne(ZION_SUBWAY, {
        arrival_months: [2],
        order: 'fewest',
        limit: 5,
      });
      expect(facility.lottery?.by_month).toHaveLength(1);
      expect(facility.lottery?.by_month[0]?.dates_without_applications).toEqual(SUBWAY_FEBRUARY);
      expect(facility.lottery?.by_date_total).toBe(21);
      expect(facility.lottery?.by_date.map(({ applications }) => applications)).toEqual([
        1, 1, 1, 1, 1,
      ]);
      expect(data.next_offset).toBe(5);
      expect(data.notice).toContain(NO_APPLICATIONS_NOTICE);
      expect(text).toContain(`| ${SUBWAY_FEBRUARY.join(', ')} |`);
    });

    it('are the same for every order, limit, and offset', async () => {
      for (const input of [
        {},
        { order: 'most', limit: 1 },
        { order: 'fewest', limit: 7, offset: 14 },
        { offset: 400 },
      ] satisfies Partial<Input>[]) {
        expect(await withoutOf(ZION_SUBWAY, { arrival_months: [2], ...input })).toEqual(
          SUBWAY_FEBRUARY,
        );
      }
    });

    it('include a run of days between two that people chose', async () => {
      expect(await withoutOf(COYOTE_BUTTES)).toEqual(daysOf('2025-02', oneTo(19).slice(8)));
    });

    it('start after the lottery’s first date and end before its last', async () => {
      // Its dates run from 2024-10-01 to 2024-10-26.
      expect(await withoutOf(DAILY_LOTTERY)).toEqual(
        daysOf('2024-10', [6, 7, 13, 14, 15, 17, 20, 21, 22, 25]),
      );
    });

    it('leave out a month with no applications at all, which the notice covers', async () => {
      const { data, facility } = await readOne(TWO_DAY_LOTTERY);
      expect(facility.lottery?.by_month.map(({ month }) => month)).toEqual(['2024-10', '2025-09']);
      expect(await withoutOf(TWO_DAY_LOTTERY)).toEqual([
        ...daysOf('2024-10', oneTo(31).slice(1)),
        ...daysOf('2025-09', oneTo(26)),
      ]);
      expect(data.notice).toContain(NO_APPLICATIONS_NOTICE);
    });

    it('are left out, and not explained, where every date has an application', async () => {
      const june = await readOne(ADVANCED_LOTTERY, { arrival_months: [6] });
      expect(june.facility.lottery?.by_month[0]).not.toHaveProperty('dates_without_applications');
      expect(june.data.notice).toBe(`${ISSUED_NOTICE} ${windowNotice(ADVANCED_LABEL)}`);
      // Its lottery lacks the same dates in October and May, which weren't asked for.
      expect(await withoutOf(ADVANCED_LOTTERY)).toHaveLength(16);
    });

    it('are every calendar day the packaged file lacks, at every lottery', async () => {
      let lotteries = 0;
      for (const { id, lottery } of packed.facilities) {
        if (!lottery) continue;
        const chosen = lottery.dates.map(([date]) => date);
        const [first = '', last = ''] = [chosen[0], chosen.at(-1)];
        const expected = lottery.months.flatMap(([month]) =>
          daysOf(month, oneTo(LAST_DAYS[Number(month.slice(5)) - 1] ?? 0)).filter(
            (date) => date > first && date < last && !chosen.includes(date),
          ),
        );
        expect(await withoutOf(id, { limit: 1 }), id).toEqual(expected);
        if (expected.length > 0) lotteries += 1;
      }
      expect(lotteries).toBe(26);
    });
  });

  describe('an early-access lottery', () => {
    it('is apart from the bookings made in its slots, and is no permit lottery', async () => {
      const { data, facility, text } = await readOne(NORTH_PINES);
      expect(facility.early_access_lotteries).toEqual([
        {
          booking_from: '2025-01-02',
          applications: 8_190,
          first_applied: '2024-11-25',
          last_applied: '2024-12-15',
        },
      ]);
      expect(facility).not.toHaveProperty('lottery');
      expect(sum(facility.reservations.map(({ bookings }) => bookings))).toBe(10_559);
      const record = await call(getFacilitiesTool, { facility_ids: [NORTH_PINES] });
      expect(record.data.facilities[0]?.bookings_fy).toBe(10_559);
      expect(data.notice).toBe(
        `${RATE_NOTICE} ${EARLY_ACCESS_NOTICE} ${windowNotice(NORTH_PINES_LABEL)}`,
      );
      expect(text).toContain('| 2025-01-02 | 8190 | 2024-11-25 | 2024-12-15 |');
    });

    it('is one row for each draw, in date order', async () => {
      const glacier = (await readOne(GLACIER)).facility.early_access_lotteries;
      expect(glacier).toEqual([
        {
          booking_from: '2025-03-05',
          applications: 374,
          first_applied: '2025-03-01',
          last_applied: '2025-03-02',
        },
        {
          booking_from: '2025-03-21',
          applications: 6_620,
          first_applied: '2025-03-15',
          last_applied: '2025-03-16',
        },
      ]);
      const canyon = (await readOne(GRAND_CANYON)).facility.early_access_lotteries ?? [];
      expect(canyon).toHaveLength(12);
      expect(sum(canyon.map(({ applications }) => applications))).toBe(18_867);
      const days = canyon.map(({ booking_from }) => booking_from);
      expect(days).toEqual([...days].sort());
      expect(days.slice(2, 4)).toEqual(['2024-12-04', '2025-01-06']);
    });

    it('is there whatever arrival_months says, since it has no trip month', async () => {
      const { data, facility } = await readOne(NORTH_PINES, { arrival_months: [1] });
      expect(facility.reservations).toEqual([]);
      expect(facility.early_access_lotteries).toHaveLength(1);
      expect(data.notice).toBe(
        `${NORTH_PINES_LABEL} has no arrivals in the months asked for; its months are 2024-10, 2025-04, 2025-05, 2025-06, 2025-07, 2025-08, and 2025-09. ${RATE_NOTICE} ${EARLY_ACCESS_NOTICE} ${windowNotice(NORTH_PINES_LABEL)}`,
      );
    });

    it('is explained once beside a permit lottery, and one notice covers both windows', async () => {
      const notice = await noticeOf({
        facility_ids: [NORTH_PINES, PINEGROVE, ADVANCED_LOTTERY],
        limit: 1,
      });
      expect(notice).toBe(
        `${RATE_NOTICE} ${ISSUED_NOTICE} ${NO_APPLICATIONS_NOTICE} ${EARLY_ACCESS_NOTICE} ${windowNotice(`${NORTH_PINES_LABEL} and ${ADVANCED_LABEL}`)}`,
      );
    });
  });

  describe('arrival_months', () => {
    it('limit every month and lottery-date row, and not the year’s applications', async () => {
      const june: Partial<Input> = { arrival_months: [6], limit: 500 };
      const { data, facility } = await readOne(ADVANCED_LOTTERY, june);
      expect(facility.reservations.map(({ month }) => month)).toEqual(['2025-06']);
      expect(facility.lottery?.by_month.map(({ month }) => month)).toEqual(['2025-06']);
      expect(facility.lottery).toMatchObject({ applications: 37_851, by_date_total: 30 });
      const dates = facility.lottery?.by_date ?? [];
      expect(dates).toHaveLength(30);
      for (const { date } of dates) expect(date).toMatch(/^2025-06-/);
      expect(sum(dates.map(({ applications }) => applications))).toBe(4_260);
      expect(data).not.toHaveProperty('next_offset');
    });

    it('take several, in any order, as numbers or text', async () => {
      for (const arrival_months of [[10, 5], ['5', ' 10 '], 10] as unknown[]) {
        const { facility } = await readOne(PINEGROVE, { arrival_months } as Partial<Input>);
        const months = facility.reservations.map(({ month }) => month);
        expect(months).toEqual(arrival_months === 10 ? ['2024-10'] : ['2024-10', '2025-05']);
      }
    });

    it('that hold nothing say which would, one facility and many, and those do', async () => {
      const { data, facility } = await readOne(PINEGROVE, { arrival_months: [1] });
      expect(facility).toMatchObject({ found: true, reservations: [] });
      expect(data.notice).toBe(
        `"PINEGROVE" (${PINEGROVE}) has no arrivals in the months asked for; its months are 2024-10, 2025-05, 2025-06, 2025-07, 2025-08, and 2025-09.`,
      );
      const september = await readOne(PINEGROVE, { arrival_months: [9] });
      expect(september.facility.reservations).toHaveLength(1);

      const notice = await noticeOf({
        facility_ids: [PINEGROVE, VEHICLE_PERMIT, LONG_MEADOW, ROGUE_RIVER],
        arrival_months: [1],
      });
      expect(notice).toContain(`"PINEGROVE" (${PINEGROVE}) has no arrivals`);
      expect(notice).toContain(
        `"Long Meadow" (${LONG_MEADOW}) has no arrivals in the months asked for; its months are 2025-07.`,
      );
      // A lottery's own months count, and it isn't explained as one here.
      expect(notice).toContain(
        `"Rogue River Wild Section" (${ROGUE_RIVER}) has no arrivals in the months asked for; its months are 2024-10,`,
      );
      expect(notice).not.toContain('These lottery windows');
      // The one that had arrivals in January isn't named.
      expect(notice).not.toContain(VEHICLE_PERMIT);
    });
  });

  describe('order', () => {
    const pageOf = async (order: Input['order']) =>
      (await readOne(ADVANCED_LOTTERY, { order, limit: 500 })).facility.lottery?.by_date;

    it('puts dates by the calendar unless asked', async () => {
      const dates = await pageOf(undefined);
      expect(dates).toHaveLength(168);
      expect(dates?.at(-1)).toEqual({ date: '2025-09-30', applications: 99 });
      expect(dates).toEqual(packedDates(ADVANCED_LOTTERY));
      expect(await pageOf('date')).toEqual(dates);
    });

    it('puts the most applications first, ties by date', async () => {
      const dates = await pageOf('most');
      expect(dates?.slice(0, 3)).toEqual([
        { date: '2025-08-01', applications: 914 },
        { date: '2025-07-25', applications: 692 },
        { date: '2025-07-18', applications: 635 },
      ]);
      expect(dates).toEqual(packedDates(ADVANCED_LOTTERY, (a, b) => b - a));
    });

    it('puts the fewest applications first, ties by date', async () => {
      const dates = await pageOf('fewest');
      expect(dates?.slice(0, 3)).toEqual([
        { date: '2024-10-23', applications: 1 },
        { date: '2024-10-29', applications: 1 },
        { date: '2024-10-27', applications: 2 },
      ]);
      expect(dates).toEqual(packedDates(ADVANCED_LOTTERY, (a, b) => a - b));
    });

    it('works inside the months asked for', async () => {
      const { facility } = await readOne(ADVANCED_LOTTERY, {
        arrival_months: [8],
        order: 'most',
        limit: 1,
      });
      expect(facility.lottery?.by_date).toEqual([{ date: '2025-08-01', applications: 914 }]);
      expect(facility.lottery?.by_date_total).toBe(31);
    });
  });

  it('says why a month with enough bookings names no busiest day', async () => {
    // Crandall Creek Cabin: 17 bookings for July, each made on a day of its own.
    const { data, facility } = await readOne('234659', { arrival_months: [7] });
    expect(facility.reservations).toHaveLength(1);
    expect(facility.reservations[0]).toMatchObject({ bookings: 17 });
    expect(facility.reservations[0]).not.toHaveProperty('busiest_booking_dates');
    expect(data.notice).toBe(
      `A month without busiest_booking_dates had no day with more than one booking. ${RATE_NOTICE}`,
    );
  });

  describe('paging', () => {
    it('walks the dates of every lottery at once, with one offset at the root', async () => {
      const seen: Record<string, string[]> = { [ADVANCED_LOTTERY]: [], [ROGUE_RIVER]: [] };
      const notices: string[] = [];
      let offset: number | undefined = 0;
      while (offset !== undefined) {
        const { data } = await read({
          facility_ids: [ADVANCED_LOTTERY, ROGUE_RIVER, PINEGROVE],
          limit: 80,
          offset,
        });
        for (const { facility_id, lottery } of data.facilities) {
          seen[facility_id]?.push(...(lottery?.by_date.map(({ date }) => date) ?? []));
        }
        notices.push(data.notice ?? '');
        offset = data.next_offset;
      }
      expect(seen[ADVANCED_LOTTERY]).toEqual(packedDates(ADVANCED_LOTTERY).map(({ date }) => date));
      expect(seen[ROGUE_RIVER]).toEqual(packedDates(ROGUE_RIVER).map(({ date }) => date));
      // Pages at 0, 80, and 160. The last one is past the Rogue River's 153 dates.
      expect(notices).toHaveLength(3);
      expect(notices[1]).not.toContain('lottery dates,');
      expect(notices[2]).toContain(
        `"Rogue River Wild Section" (${ROGUE_RIVER}) has 153 lottery dates, all before offset 160.`,
      );
    });

    it('ends on a full last page, and says so past it, one and many', async () => {
      const whole = await readOne(DAILY_LOTTERY, { limit: 16 });
      expect(whole.facility.lottery?.by_date).toHaveLength(16);
      expect(whole.data).not.toHaveProperty('next_offset');
      const past = await readOne(DAILY_LOTTERY, { offset: 16 });
      expect(past.facility.lottery).toMatchObject({ by_date: [], by_date_total: 16 });
      expect(past.facility.lottery?.by_month).toHaveLength(1);
      expect(past.data).not.toHaveProperty('next_offset');
      expect(past.data.notice).toContain(
        `"Enchantment Permit Area Daily Lottery" (${DAILY_LOTTERY}) has 16 lottery dates, all before offset 16.`,
      );
      // Cape Lookout's duck blinds were drawn for one day.
      expect(await noticeOf({ facility_ids: ['10063832', ROGUE_RIVER], offset: 153 })).toMatch(
        / has 1 lottery date, before offset 153\. .* has 153 lottery dates, all before offset 153\./,
      );
    });

    it('lowers a limit above 500 and says so', async () => {
      const above = await readOne(ADVANCED_LOTTERY, { limit: 501 });
      expect(above.facility.lottery?.by_date).toHaveLength(168);
      expect(above.data.notice).toContain('The limit of 501 was lowered to 500');
      const atCap = await readOne(ADVANCED_LOTTERY, { limit: 500 });
      expect(atCap.data.notice).not.toContain('lowered');
    });
  });

  describe('facilities without history', () => {
    it('say when the first site was added, if that was after the year', async () => {
      const { data, facility } = await readOne(LOST_MEADOW);
      expect(facility).toEqual({
        facility_id: LOST_MEADOW,
        name: 'Lost Meadow',
        found: true,
        booking_url: 'https://www.recreation.gov/camping/campgrounds/10404057',
        reservations: [],
      });
      expect(data.notice).toBe(
        `No bookings or applications are on record at "Lost Meadow" (${LOST_MEADOW}) for arrivals from 2024-10-01 to 2025-09-30. The first site at "Lost Meadow" was added on 2026-07-07, after that.`,
      );
    });

    it('are named together, and only the late one is explained', async () => {
      const notice = await noticeOf({ facility_ids: [MCCOY_CREEK, LOST_MEADOW] });
      expect(notice).toMatch(
        /^No bookings or applications are on record at .*\(239049\) or .*\(10404057\) for arrivals/,
      );
      expect(notice.match(/The first site at/g)).toHaveLength(1);
    });

    it('are told from IDs nothing has, one and many, and the call named returns IDs that work', async () => {
      const { data, facility, text } = await readOne('nope');
      expect(facility).toEqual({ facility_id: 'nope', found: false, reservations: [] });
      expect(data.notice).toBe(
        'No facility has the ID nope; recreation_find_facilities returns the IDs to pass.',
      );
      expect(text).toContain('**Facility ID:** nope · **Found:** no');
      expect(await noticeOf({ facility_ids: ['nope', 'gone', PINEGROVE] })).toMatch(
        /^No facility has the ID nope or gone;/,
      );
      const found = await call(findFacilitiesTool, { query: 'enchantment', kinds: ['permit'] });
      const facility_ids = found.data.facilities.map(({ facility_id }) => facility_id);
      const { facilities } = (await read({ facility_ids })).data;
      expect(facilities).toHaveLength(2);
      for (const { lottery } of facilities) expect(lottery?.applications).toBeGreaterThan(0);
    });
  });

  it('answers in the order asked, once each', async () => {
    const { data } = await read({
      facility_ids: [ROGUE_RIVER, 'nope', PINEGROVE, ` ${ROGUE_RIVER}`, LOST_MEADOW],
    });
    expect(data.facilities.map(({ facility_id, found }) => [facility_id, found])).toEqual([
      [ROGUE_RIVER, true],
      ['nope', false],
      [PINEGROVE, true],
      [LOST_MEADOW, true],
    ]);
  });

  it('reads ten IDs', async () => {
    const ten = Array.from({ length: 10 }, (_, i) => `x${i}`);
    const { data, text } = await read({ facility_ids: [...ten, 'x3', ''] });
    expect(data.facilities.map(({ facility_id }) => facility_id)).toEqual(ten);
    expect(data).not.toHaveProperty('unread_facility_ids');
    expect(text).not.toContain('Unread facility IDs');
    expect(data.notice).not.toContain('were read');
  });

  it('reads the first ten of a longer list, and names the rest on every page', async () => {
    const ten = [...Array.from({ length: 9 }, (_, i) => `x${i}`), ADVANCED_LOTTERY];
    const facility_ids = [...ten, ROGUE_RIVER, 'x9'];
    for (const offset of [0, 100]) {
      const { data, text } = await read({ facility_ids, limit: 100, offset });
      expect(data.facilities.map(({ facility_id }) => facility_id)).toEqual(ten);
      expect(data.unread_facility_ids).toEqual([ROGUE_RIVER, 'x9']);
      expect(data.notice).toContain(
        `The first 10 of 12 facility_ids were read. Pass the other 2 in another call: ${ROGUE_RIVER}, x9.`,
      );
      // An ID that wasn't read is never called unknown.
      expect(data.notice).toMatch(/No facility has the ID x0, .*, or x8;/);
      expect(text).toContain(`**Unread facility IDs:** ${ROGUE_RIVER}, x9`);
    }
    const { data } = await read({ facility_ids: [ROGUE_RIVER, 'x9'] });
    expect(data.facilities.map(({ found }) => found)).toEqual([true, false]);
  });

  it.each<[what: string, input: unknown, field: string]>([
    ['no facility', {}, 'facility_ids'],
    ['a list of blanks', { facility_ids: ['', ' '] }, 'facility_ids'],
    ['month 0', { facility_ids: [PINEGROVE], arrival_months: [0] }, 'arrival_months'],
    ['month 13', { facility_ids: [PINEGROVE], arrival_months: [13] }, 'arrival_months'],
    ['an unknown order', { facility_ids: [PINEGROVE], order: 'least' }, 'order'],
    ['a limit of 0', { facility_ids: [PINEGROVE], limit: 0 }, 'limit'],
    ['a negative offset', { facility_ids: [PINEGROVE], offset: -1 }, 'offset'],
  ])('refuses %s, by name', async (_what, input, field) => {
    const { code, message } = await fail(getBookingHistoryTool, input);
    expect(code).toBe(-32602);
    expect(message).toContain(field);
  });

  it('links the page recreation_get_facilities links, for each kind of facility', async () => {
    const facility_ids = [NORTH_PINES, ADVANCED_LOTTERY, MAMMOTH_CAVE, COCONINO_TREES, MCCOY_CREEK];
    const urls = [
      'https://www.recreation.gov/camping/campgrounds/232449',
      'https://www.recreation.gov/permits/233273',
      'https://www.recreation.gov/ticket/facility/234640',
      'https://www.recreation.gov/tree-permits/0761fcb1-ebb8-11ea-895c-7e0f799b6940',
      'https://www.recreation.gov/camping/poi/239049',
    ];
    const { data } = await read({ facility_ids });
    expect(data.facilities.map(({ booking_url }) => booking_url)).toEqual(urls);
    const other = await call(getFacilitiesTool, { facility_ids, sections: ['contact'] });
    expect(other.data.facilities.map(({ booking_url }) => booking_url)).toEqual(urls);
  });

  // Last, since they change the page lists the suite serves.
  describe('page lists', () => {
    /** The real pages of the facilities here; Floyd Collins had none. */
    const pages = {
      ...REAL_PAGES,
      '/campground/sitemap2.xml.gz': [`/camping/campgrounds/${NORTH_PINES}`],
      '/permit/sitemap2.xml.gz': [`/permits/${MYSTERY_CANYON}`],
      '/vehiclepermit/sitemap1.xml.gz': [
        `/vehiclepermits/${VEHICLE_PERMIT}`,
        '/vehiclepermits/unbooked',
      ],
    };

    it('checks the parent on listed tour links and reports thin months only when returned', async () => {
      publishPages(directory.mirrorDir, {
        '/tour/sitemap1.xml.gz': [
          '/ticket/234640/ticket/106',
          '/ticket/other/ticket/93',
          '/ticket/10088514/ticket/10088515',
        ],
      });
      const june = await readOne(MAMMOTH_CAVE, { arrival_months: [6], by_tour: true });
      expect(june.data.tours?.find((t) => t.tour_id === '106')?.booking_url).toBe(
        'https://www.recreation.gov/ticket/234640/ticket/106',
      );
      expect(june.data.tours?.find((t) => t.tour_id === '93')).not.toHaveProperty('booking_url');
      expect(june.data.notice).not.toContain(SMALL_COUNT_NOTICE);
      const august = await readOne(MAMMOTH_CAVE, { arrival_months: [8], by_tour: true });
      expect(august.data.tours?.find((t) => t.tour_id === '94')?.reservations).toEqual([
        { month: '2025-08', inventory_type: 'TICKET', bookings: 9 },
      ]);
      expect(august.data.notice?.split(SMALL_COUNT_NOTICE)).toHaveLength(2);
      const unnamed = await readOne('10088514', { by_tour: true });
      const first = unnamed.data.tours?.find((t) => t.tour_id === '10088515');
      expect(first?.booking_url).toBe('https://www.recreation.gov/ticket/10088514/ticket/10088515');
      expect(first).not.toHaveProperty('name');
    });

    it('send nobody to a page that isn’t there', async () => {
      publishPages(directory.mirrorDir, pages);
      const { data, facility, text } = await readOne(FLOYD_COLLINS);
      expect(data.sitemap_date).toBe('2026-12-22');
      expect(facility).not.toHaveProperty('booking_url');
      expect(facility.lottery?.applications).toBe(631);
      expect(data.notice).toBe(
        `${SMALL_COUNT_NOTICE} ${ISSUED_NOTICE} ${NO_APPLICATIONS_NOTICE} ${WITHHELD_NOTICE} These lottery windows are from fiscal year 2025. No booking page is listed today for ${FLOYD_COLLINS_LABEL}.`,
      );
      expect(text).not.toContain('booking_url');
      expect(factsOf(records(text)[0] ?? '')).not.toHaveProperty('Booking page');
    });

    it('name the lotteries with a page apart from those without', async () => {
      // Glacier's page is in none of the lists above.
      const facility_ids = [GLACIER, NORTH_PINES, FLOYD_COLLINS, ADVANCED_LOTTERY, PINEGROVE];
      expect(await noticeOf({ facility_ids, limit: 1 })).toBe(
        `${SMALL_COUNT_NOTICE} ${RATE_NOTICE} ${ISSUED_NOTICE} ${NO_APPLICATIONS_NOTICE} ${WITHHELD_NOTICE} ${EARLY_ACCESS_NOTICE} ${windowNotice(`${NORTH_PINES_LABEL} and ${ADVANCED_LABEL}`)} No booking page is listed today for "Glacier National Park Wilderness Permits" (${GLACIER}) or ${FLOYD_COLLINS_LABEL}.`,
      );
    });

    it('give a page to a facility that only they and the history have', async () => {
      const { facility } = await readOne(VEHICLE_PERMIT);
      expect(facility.booking_url).toBe('https://www.recreation.gov/vehiclepermits/250848');
      expect(facility.name).toBe('Clear Creek Management Area');
      // One the history lacks too can't be told from a mistyped ID.
      const unbooked = await readOne('unbooked');
      expect(unbooked.facility).toEqual({
        facility_id: 'unbooked',
        found: false,
        reservations: [],
      });
    });
  });
});

describe('recreation_get_booking_history of a campground nobody booked', () => {
  // Its one site was created on 2020-01-01, well before the year began.
  useDirectory(
    addCampgrounds([{ id: 'quiet', name: 'Quiet Camp', sites: [{ id: 'q1', name: '1' }] }]),
  );

  it('doesn’t blame the date its first site was added', async () => {
    const { data, facility } = await readOne('quiet');
    expect(facility).toMatchObject({ name: 'Quiet Camp', found: true, reservations: [] });
    expect(data.notice).toBe(
      'No bookings or applications are on record at "Quiet Camp" (quiet) for arrivals from 2024-10-01 to 2025-09-30.',
    );
  });
});

describe('recreation_get_booking_history without a directory', () => {
  beforeAll(() => {
    freezeClock();
    openStoreOn(tempDir());
  });
  afterAll(() => {
    closeStore();
    vi.useRealTimers();
  });

  const FROM_HISTORY = [PINEGROVE, ADVANCED_LOTTERY, NORTH_PINES, VEHICLE_PERMIT];

  it('gives whole-year rates and only the requested tour months without opening a directory', async () => {
    const { data, text } = await read({
      facility_ids: ['232123', MAMMOTH_CAVE, '232447', '231935', '232250', '255240'],
      arrival_months: [6],
      by_tour: true,
      offset: 100,
      order: 'most',
      limit: 1,
    });
    const [whitney, mammoth, upper, yurts, serrano, rv] = data.facilities;
    expect(whitney?.nightly_rates).toContainEqual({
      raw_type: 'STANDARD NONELECTRIC',
      nightly_usd: 34,
      per_stay_usd: 8,
      bookings: 1429,
      bookings_examined: 2351,
    });
    expect(upper?.nightly_rates).toContainEqual(
      expect.objectContaining({ nightly_usd: 36, per_stay_usd: 0 }),
    );
    expect(yurts?.nightly_rates).toContainEqual(
      expect.objectContaining({ raw_type: 'YURT', nightly_usd: 106.23, per_stay_usd: 107 }),
    );
    expect(serrano?.nightly_rates).toBeUndefined();
    expect(rv?.nightly_rates?.find((row) => row.raw_type === 'RV ELECTRIC')).toBeUndefined();
    expect(text).toContain('before tax');
    expect(mammoth?.reservations[0]?.bookings).toBe(24158);
    expect(data.tours).toHaveLength(17);
    expect(data.tours?.find((t) => t.tour_id === '106')).toMatchObject({
      facility_id: MAMMOTH_CAVE,
      name: 'Frozen Niagara',
      reservations: [{ month: '2025-06', bookings: 1078, lead_days: { p50: 22, p90: 42 } }],
    });
    expect(data.tours?.some((t) => t.booking_url)).toBe(false);
    expect(data.notice).toContain('5 bookings');
    expect(text).toContain('Frozen Niagara');
  });

  it('suggests the breakdown only when multiple historical products match', async () => {
    const { data } = await readOne(MAMMOTH_CAVE, { arrival_months: [6] });
    expect(data.tours).toBeUndefined();
    expect(data.notice).toContain('by_tour');
    expect((await readOne('232447', { by_tour: false })).data.notice).not.toContain('by_tour');
    expect(
      (await fail(getBookingHistoryTool, { facility_ids: [MAMMOTH_CAVE], by_tour: 'sometimes' }))
        .text,
    ).toContain('by_tour');
  });

  it('answers for every facility the history holds, and links no page', async () => {
    const { data, text } = await read({ facility_ids: FROM_HISTORY, limit: 1 });
    expect(data.facilities.map(({ found, name }) => [found, name])).toEqual([
      [true, 'PINEGROVE'],
      [true, 'Enchantment Permit Area Advanced Lottery'],
      [true, 'North Pines Campground'],
      [true, 'Clear Creek Management Area'],
    ]);
    for (const facility of data.facilities) expect(facility).not.toHaveProperty('booking_url');
    expect(data).toMatchObject({ fiscal_year: 2025, attribution: expect.any(String) });
    expect(data).not.toHaveProperty('data_as_of');
    expect(data).not.toHaveProperty('sitemap_date');
    expect(text).not.toContain('Directory as of');
    expect(data.notice).toBe(
      `${RATE_NOTICE} ${ISSUED_NOTICE} ${NO_APPLICATIONS_NOTICE} ${EARLY_ACCESS_NOTICE} These lottery windows are from fiscal year 2025; check the current window on Recreation.gov.`,
    );
  });

  it('answers the same while a first build is on its way, without waiting for it', async () => {
    const before = await read({ facility_ids: FROM_HISTORY });
    closeStore();
    openStoreOn(tempDir(), { autoBuild: true });
    expect((await read({ facility_ids: FROM_HISTORY })).data).toEqual(before.data);
    const { data } = await fail(getBookingHistoryTool, { facility_ids: [PINEGROVE, 'nope'] });
    expect(data.reason).toBe('directory_not_ready');
    closeStore();
    openStoreOn(tempDir());
  });

  it('fails as a whole when one ID needs the directory', async () => {
    const { data } = await fail(getBookingHistoryTool, { facility_ids: [PINEGROVE, 'nope'] });
    expect(data.reason).toBe('directory_not_built');
  });
});

describe('recreation_get_booking_history over a made-up history', () => {
  const PACKAGED = new URL('../../assets/booking-history.json.gz', import.meta.url).href;
  const HISTORY = {
    fiscalYear: 2026,
    arrivalsFrom: '2025-10-01',
    arrivalsTo: '2026-09-30',
    source: { etag: 'abc-1' },
    facilities: [
      {
        id: 'draws',
        name: 'Only Draws',
        reservations: [],
        earlyAccess: [
          ['2025-12-01', 9, null, null],
          ['2026-01-02', 10, '2025-11-25', '2025-12-04'],
        ],
      },
    ],
  };

  afterEach(() => {
    vi.doUnmock('node:fs');
    vi.resetModules();
  });

  /** Reads one facility through fresh modules that find {@link HISTORY} in the package, with no directory. */
  async function readMadeUp(input: Partial<Input> = {}) {
    vi.resetModules();
    vi.doMock('node:fs', async (importOriginal) => {
      const fs = await importOriginal<typeof import('node:fs')>();
      const readPackaged = (path: URL | string, ...rest: []) =>
        String(path) === PACKAGED
          ? gzipSync(JSON.stringify(HISTORY))
          : fs.readFileSync(path, ...rest);
      return {
        ...fs,
        default: { ...fs, readFileSync: readPackaged },
        readFileSync: readPackaged,
      };
    });
    const harness = await import('./harness.js');
    const { getBookingHistoryTool: tool } = await import(
      '@/mcp-server/tools/definitions/get-booking-history.tool.js'
    );
    const store = await import('@/services/directory/directory-store.js');
    harness.openStoreOn(tempDir());
    const { data, text } = await harness.call(tool, { facility_ids: ['draws'], ...input });
    store.closeStore();
    return { data, facility: data.facilities[0], text };
  }

  it('gives a small draw only its count, on both surfaces', async () => {
    const { data, facility, text } = await readMadeUp();
    expect(data.notice).toContain(WITHHELD_NOTICE);
    expect(text).toContain(WITHHELD_NOTICE);
    expect(facility).toStrictEqual({
      facility_id: 'draws',
      name: 'Only Draws',
      found: true,
      reservations: [],
      early_access_lotteries: [
        { booking_from: '2025-12-01', applications: 9 },
        {
          booking_from: '2026-01-02',
          applications: 10,
          first_applied: '2025-11-25',
          last_applied: '2025-12-04',
        },
      ],
    });
    expect(text).toContain('| 2025-12-01 | 9 | – | – |');
  });

  it('names no months for a facility that has only draws', async () => {
    const expected = `${WITHHELD_NOTICE} ${EARLY_ACCESS_NOTICE} These lottery windows are from fiscal year 2026; check the current window on Recreation.gov.`;
    expect((await readMadeUp()).data.notice).toBe(expected);
    expect((await readMadeUp({ arrival_months: [1] })).data.notice).toBe(expected);
  });
});

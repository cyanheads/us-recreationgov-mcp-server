/**
 * @fileoverview Shapes the packaged booking history for a set of facilities:
 * the arrival months asked for, one page of lottery dates each, every
 * early-access draw, and what the numbers don't say. A directory adds the page
 * where each is booked today, and for an ID the history lacks it tells a
 * facility without bookings from one that doesn't exist.
 * @module services/query/history-query
 */

import type { Directory } from '@/services/directory/directory-store.js';
import type { FacilityRow } from '@/services/directory/types.js';
import {
  type BookingMonth,
  type DateCount,
  type EarlyAccessLottery,
  type FacilityHistory,
  type FacilityLottery,
  getHistory,
  historyPeriod,
  type LeadDays,
  MIN_DESCRIBED,
  type NightlyRate,
} from '@/services/history/booking-history.js';
import { describeUnknownFacilities, labelFacility } from './facility-ids.js';
import { facilityPage, listedFacilityUrl, listedTourUrl } from './page-url.js';
import { joinNames, plural, quoteName } from './phrasing.js';
import { present } from './present.js';

export const LOTTERY_ORDERS = ['date', 'most', 'fewest'] as const;
/** `most` and `fewest` are by applications. */
export type LotteryOrder = (typeof LOTTERY_ORDERS)[number];

export interface HistorySearch {
  /** 1 to 12; empty for all. Applies to every month and lottery-date row. */
  arrivalMonths: readonly number[];
  byTour: boolean;
  facilityIds: readonly string[];
  /** Lottery dates per facility, as is `offset`. */
  limit: number;
  offset: number;
  order: LotteryOrder;
}

export interface ReservationMonth {
  bookings: number;
  busiest_booking_dates?: { bookings: number; date: string }[];
  inventory_type: string;
  lead_days?: LeadDays;
  median_nights?: number;
  month: string;
}

export interface LotteryResult {
  /** Of the whole fiscal year, whatever months were asked for. */
  applications: number;
  by_date: { applications: number; date: string }[];
  by_date_total: number;
  by_month: {
    applications: number;
    dates_without_applications?: string[];
    first_applied?: string;
    last_applied?: string;
    month: string;
    permits_issued?: number;
  }[];
}

/** A draw for a time to book in, before booking opened to everyone. */
export interface EarlyAccessResult {
  applications: number;
  booking_from: string;
  first_applied?: string;
  last_applied?: string;
}

export interface FacilityBookings {
  /** Its page today. Absent when it has none, or without a directory. */
  booking_url?: string;
  /** Of the whole fiscal year, since a draw has no trip month. */
  early_access_lotteries?: EarlyAccessResult[];
  facility_id: string;
  found: boolean;
  lottery?: LotteryResult;
  name?: string;
  nightly_rates?: NightlyRate[];
  reservations: ReservationMonth[];
}

interface TourBookings {
  booking_url?: string;
  facility_id: string;
  name?: string;
  reservations: ReservationMonth[];
  tour_id: string;
}

/** The IDs only a directory can tell from a typing error. */
export const idsWithoutHistory = (ids: readonly string[]): string[] =>
  ids.filter((id) => getHistory(id) === undefined);

/**
 * Reads the history of each facility in the order asked.
 *
 * @param directory - Needed when {@link idsWithoutHistory} returns any; without
 *   one, no facility has a `booking_url`.
 */
export function readBookings(
  directory: Directory | undefined,
  search: HistorySearch,
): {
  facilities: FacilityBookings[];
  tours: TourBookings[];
  nextOffset?: number;
  notices: string[];
} {
  const months = new Set(search.arrivalMonths);
  /** Takes `YYYY-MM` and `YYYY-MM-DD`. */
  const isAsked = (date: string) => months.size === 0 || months.has(Number(date.slice(5, 7)));
  const rows = readFacilities(directory, search.facilityIds);
  const tourNotices: string[] = [];
  const tours: TourBookings[] = [];
  const facilities = search.facilityIds.map((id): FacilityBookings => {
    const history = getHistory(id);
    const row = rows.get(id);
    if (!history && !row) return { facility_id: id, found: false, reservations: [] };
    const result: FacilityBookings = present({
      facility_id: id,
      name: row?.name ?? history?.name,
      nightly_rates: history?.nightlyRates,
      found: true,
      booking_url: directory && bookingUrl(directory, id, row),
      reservations: (history?.reservations ?? [])
        .filter(({ month }) => isAsked(month))
        .map(toMonth),
      lottery: history?.lottery && toLottery(history.lottery, search, isAsked),
      early_access_lotteries: history?.earlyAccessLotteries?.map(toEarlyAccess),
    });
    const products = history?.tours ?? [];
    if (search.byTour) {
      let unassigned = result.reservations.reduce(
        (sum, r) => sum + (['TICKET', 'TIMED_ENTRY'].includes(r.inventory_type) ? r.bookings : 0),
        0,
      );
      for (const tour of products) {
        const reservations = tour.reservations.filter(({ month }) => isAsked(month)).map(toMonth);
        if (!reservations.length) continue;
        for (const row of reservations) unassigned -= row.bookings;
        tours.push(
          present({
            facility_id: id,
            tour_id: tour.id,
            name: tour.name,
            booking_url: directory && listedTourUrl(directory, id, tour.id),
            reservations,
          }),
        );
      }
      if (unassigned > 0)
        tourNotices.push(
          `${labelOf(result)} has ${plural(unassigned, 'booking', 'bookings')} without a specific ticket product in the selected months.`,
        );
    } else if (
      products.filter((tour) => tour.reservations.some(({ month }) => isAsked(month))).length > 1
    ) {
      tourNotices.push(
        `${labelOf(result)} combines several ticket products. Repeat with by_tour: true for their individual lead times.`,
      );
    }
    return result;
  });
  const { limit, offset } = search;
  const hasMore = facilities.some(
    ({ lottery }) => lottery !== undefined && offset + limit < lottery.by_date_total,
  );
  return {
    facilities,
    tours,
    ...(hasMore && { nextOffset: offset + limit }),
    notices: [
      ...(directory
        ? describeUnknownFacilities(
            directory,
            facilities.filter(({ found }) => !found).map(({ facility_id: id }) => id),
          )
        : []),
      ...describeUnbooked(
        idsWithoutHistory(search.facilityIds).flatMap((id) => rows.get(id) ?? []),
      ),
      ...describeOtherMonths(facilities),
      ...describeSmallCounts([...facilities, ...tours]),
      ...tourNotices,
      ...(tours.some((t) => !t.name || !t.booking_url)
        ? [
            'Tour IDs identify historical ticket products. A matching export name or listed page may be unavailable.',
          ]
        : []),
      ...(facilities.some((f) => f.nightly_rates)
        ? [
            'Nightly and per-stay amounts are estimates before tax for the whole fiscal year. Totals can include cancellations and do not identify individual fees or current or seasonal prices.',
          ]
        : []),
      ...describePastDates(facilities, search.offset),
      ...describeTreePermits(facilities),
      ...describeLotteries(facilities, directory !== undefined),
    ],
  };
}

type DirectoryFacility = Pick<
  FacilityRow,
  'first_site_created' | 'id' | 'kind' | 'name' | 'raw_type' | 'reservable'
>;

function readFacilities(
  directory: Directory | undefined,
  ids: readonly string[],
): Map<string, DirectoryFacility> {
  if (!directory) return new Map();
  const rows = directory.handle
    .prepare<DirectoryFacility>(
      `SELECT id, name, kind, raw_type, reservable, first_site_created FROM facility
       WHERE id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(ids));
  return new Map(rows.map((row) => [row.id, row]));
}

function bookingUrl(
  directory: Directory,
  id: string,
  row: DirectoryFacility | undefined,
): string | undefined {
  return row ? facilityPage(directory, row).url : listedFacilityUrl(directory, id);
}

const toMonth = (row: BookingMonth): ReservationMonth =>
  present({
    inventory_type: row.inventoryType,
    month: row.month,
    bookings: row.bookings,
    lead_days: row.leadDays,
    busiest_booking_dates: row.busiestBookingDates?.map(({ count, date }) => ({
      date,
      bookings: count,
    })),
    median_nights: row.medianNights,
  });

const DATE_ORDERS: Record<LotteryOrder, (a: DateCount, b: DateCount) => number> = {
  date: () => 0,
  most: (a, b) => b.count - a.count,
  fewest: (a, b) => a.count - b.count,
};

function toLottery(
  { applications, byDate, byMonth }: FacilityLottery,
  { limit, offset, order }: HistorySearch,
  isAsked: (date: string) => boolean,
): LotteryResult {
  // The source is in date order and the sort is stable, so equal counts stay in it.
  const dates = byDate.filter(({ date }) => isAsked(date)).sort(DATE_ORDERS[order]);
  const page = dates.slice(offset, offset + limit);
  const findUnchosen = unchosenDates(byDate);
  return {
    applications,
    by_month: byMonth
      .filter(({ month }) => isAsked(month))
      .map((row) =>
        present({
          month: row.month,
          applications: row.applications,
          permits_issued: row.permitsIssued,
          first_applied: row.firstApplied,
          last_applied: row.lastApplied,
          dates_without_applications: findUnchosen(row.month),
        }),
      ),
    by_date: page.map(({ count, date }) => ({ date, applications: count })),
    by_date_total: dates.length,
  };
}

/**
 * Finds the days of a month that no application put first, only between the
 * lottery's first and last date: past them nothing says it was still open.
 *
 * @param byDate - All of a lottery's dates, in date order.
 */
function unchosenDates(byDate: readonly DateCount[]): (month: string) => string[] | undefined {
  const chosen = new Set(byDate.map(({ date }) => date));
  const first = byDate.at(0)?.date ?? '';
  const last = byDate.at(-1)?.date ?? '';
  return (month) => {
    const days = daysIn(month).filter((day) => day > first && day < last && !chosen.has(day));
    return days.length > 0 ? days : undefined;
  };
}

/** The days of a `YYYY-MM` month as `YYYY-MM-DD`. */
function daysIn(month: string): string[] {
  // Day 0 of the next month is the last of this one, and months count from 0 here.
  const end = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0);
  const count = new Date(end).getUTCDate();
  return Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}

const toEarlyAccess = (draw: EarlyAccessLottery): EarlyAccessResult =>
  present({
    booking_from: draw.bookingFrom,
    applications: draw.applications,
    first_applied: draw.firstApplied,
    last_applied: draw.lastApplied,
  });

// ── Notices ─────────────────────────────────────────────────────────────

/** Unknown IDs and unnamed historical facilities still have a label. */
const labelOf = ({ facility_id, name }: Pick<FacilityBookings, 'facility_id' | 'name'>) =>
  name === undefined ? facility_id : labelFacility({ facility_id, name });

/** Facilities that exist but have no row, and whether they were there yet. */
function describeUnbooked(facilities: readonly DirectoryFacility[]): string[] {
  if (facilities.length === 0) return [];
  const { arrivalsFrom, arrivalsTo } = historyPeriod();
  const labels = facilities.map(({ id, name }) => labelFacility({ facility_id: id, name }));
  return [
    `No bookings or applications are on record at ${joinNames(labels, 'or')} for arrivals from ${arrivalsFrom} to ${arrivalsTo}.`,
    ...facilities.flatMap(({ first_site_created: created, name }) =>
      created !== null && created > arrivalsTo
        ? [`The first site at ${quoteName(name)} was added on ${created}, after that.`]
        : [],
    ),
  ];
}

const monthsOf = ({ lottery, reservations }: FacilityHistory) => [
  ...new Set([...reservations, ...(lottery?.byMonth ?? [])].map(({ month }) => month).sort()),
];

const hasLotteryMonth = ({ lottery }: FacilityBookings) =>
  lottery !== undefined && lottery.by_month.length > 0;

/** Facilities with history, but none in the arrival months asked for. */
const describeOtherMonths = (facilities: readonly FacilityBookings[]): string[] =>
  facilities.flatMap((facility) => {
    if (facility.reservations.length > 0 || hasLotteryMonth(facility)) return [];
    const history = getHistory(facility.facility_id);
    // One with nothing but early-access draws has no month at all.
    const months = history ? monthsOf(history) : [];
    return months.length > 0
      ? [
          `${labelOf(facility)} has no arrivals in the months asked for; its months are ${joinNames(months)}.`,
        ]
      : [];
  });

/** Why some months have a count and nothing else. */
function describeSmallCounts(groups: readonly (FacilityBookings | TourBookings)[]): string[] {
  const rows = groups.flatMap(({ reservations }) => reservations);
  const notes = [
    ...(rows.some(({ bookings }) => bookings < MIN_DESCRIBED)
      ? [`A month with under ${MIN_DESCRIBED} bookings gives only its count.`]
      : []),
    ...(rows.some(
      ({ bookings, busiest_booking_dates: dates }) =>
        bookings >= MIN_DESCRIBED && dates === undefined,
    )
      ? ['A month without busiest_booking_dates had no day with more than one booking.']
      : []),
  ];
  return notes;
}

const describePastDates = (facilities: readonly FacilityBookings[], offset: number): string[] =>
  facilities.flatMap((facility) => {
    const { lottery } = facility;
    if (!lottery || lottery.by_date.length > 0 || lottery.by_date_total === 0) return [];
    return [
      `${labelOf(facility)} has ${plural(lottery.by_date_total, 'lottery date,', 'lottery dates, all')} before offset ${offset}.`,
    ];
  });

const describeTreePermits = (facilities: readonly FacilityBookings[]): string[] =>
  facilities.some(({ reservations }) =>
    reservations.some(({ inventory_type: type }) => type === 'TREE_PERMIT'),
  )
    ? [
        'For Christmas tree permits, month is when the season opened and busiest_booking_dates is when they sold; most sell after the opening day, so there are no lead_days.',
      ]
    : [];

const hasEarlyAccess = ({ early_access_lotteries: draws }: FacilityBookings) => draws !== undefined;

/** What the numbers of either kind of lottery mean, and where its window is today. */
function describeLotteries(
  facilities: readonly FacilityBookings[],
  hasDirectory: boolean,
): string[] {
  const drawn = facilities.filter(hasLotteryMonth);
  const isIssued = ({ lottery }: FacilityBookings) =>
    lottery?.by_month.some(({ permits_issued: issued }) => issued !== undefined);
  const unissued = drawn.filter((facility) => !isIssued(facility));
  const hasUnchosen = ({ lottery }: FacilityBookings) =>
    lottery?.by_month.some(({ dates_without_applications: dates }) => dates !== undefined);
  const withheld = (row: LotteryResult['by_month'][number] | EarlyAccessResult) =>
    row.applications < MIN_DESCRIBED && !row.first_applied && !row.last_applied;
  return [
    ...(unissued.length < drawn.length
      ? [
          'permits_issued includes walk-ups and rebooked cancellations, so applications divided by permits compares months but is not a chance of winning.',
        ]
      : []),
    ...(unissued.length > 0
      ? [
          `The reservation file has no permit rows for ${joinNames(unissued.map(labelOf))} in these months, so permits_issued is absent.`,
        ]
      : []),
    ...(drawn.some(hasUnchosen)
      ? [
          "Nobody put the dates in dates_without_applications first, or they weren't offered; the source doesn't say which. A month asked for without a by_month row has no applications on record.",
        ]
      : []),
    ...(facilities.some(
      ({ lottery, early_access_lotteries }) =>
        lottery?.by_month.some(withheld) || early_access_lotteries?.some(withheld),
    )
      ? [
          `For a lottery month or early-access draw with fewer than ${MIN_DESCRIBED} applications, the first and last application dates are withheld.`,
        ]
      : []),
    ...(facilities.some(hasEarlyAccess)
      ? [
          'An early-access lottery gives a time to book, not a permit or a site; bookings made then are counted in reservations.',
        ]
      : []),
    ...describeWindows(
      facilities.filter((facility) => hasLotteryMonth(facility) || hasEarlyAccess(facility)),
      hasDirectory,
    ),
  ];
}

/** That the windows are past ones, and where the current one is: only on a page that is there. */
function describeWindows(lotteries: readonly FacilityBookings[], hasDirectory: boolean): string[] {
  if (lotteries.length === 0) return [];
  const past = `These lottery windows are from fiscal year ${historyPeriod().fiscalYear}`;
  if (!hasDirectory) return [`${past}; check the current window on Recreation.gov.`];
  const labelsWhere = (hasPage: boolean) =>
    lotteries.filter(({ booking_url: url }) => (url !== undefined) === hasPage).map(labelOf);
  const paged = labelsWhere(true);
  const unpaged = labelsWhere(false);
  return [
    paged.length > 0
      ? `${past}; check the current window on the booking page: booking_url for ${joinNames(paged)}.`
      : `${past}.`,
    ...(unpaged.length > 0
      ? [`No booking page is listed today for ${joinNames(unpaged, 'or')}.`]
      : []),
  ];
}

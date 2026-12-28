/**
 * @fileoverview The packaged booking history: how each facility was booked in
 * one published fiscal year. `scripts/build-booking-history.ts` writes it to
 * `assets/booking-history.json.gz` from Recreation.gov's yearly reservation
 * file. It needs no directory, so it answers during the first build. Reads are
 * synchronous; the first one loads and validates the file.
 * @module services/history/booking-history
 */

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { z } from '@cyanheads/mcp-ts-core';

/** Minimum count for booking details or a lottery application window in the packaged file. */
export const MIN_DESCRIBED = 10;

/** Days between booking and arrival, at five percentiles of one month's bookings. */
export interface LeadDays {
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

/** A count for one calendar day. */
export interface DateCount {
  count: number;
  /** `YYYY-MM-DD`. */
  date: string;
}

/**
 * One facility's bookings of one inventory type for one arrival month. Under 10
 * bookings the count stands alone.
 */
export interface BookingMonth {
  bookings: number;
  /** Up to three UTC days with the most bookings made, busiest first. */
  busiestBookingDates?: DateCount[];
  /** The source's `inventorytype`, for example `CAMPING`. */
  inventoryType: string;
  /** Absent for tree permits, whose start date is the season's opening day. */
  leadDays?: LeadDays;
  /** Absent where the source states no usable end date. */
  medianNights?: number;
  /** Arrival month, `YYYY-MM`. For a tree permit, the month its season opened. */
  month: string;
}

/** Lottery applications whose first choice falls in one month. */
export interface LotteryMonth {
  applications: number;
  /** First UTC day someone applied. Absent under 10 applications, as is `lastApplied`. */
  firstApplied?: string;
  lastApplied?: string;
  /** `YYYY-MM`. */
  month: string;
  /** Permits or tickets booked at the facility for the month. Absent when the source has none. */
  permitsIssued?: number;
}

export interface FacilityLottery {
  applications: number;
  /** Applications per first-choice date, in date order. */
  byDate: DateCount[];
  /** In month order. */
  byMonth: LotteryMonth[];
}

/**
 * One draw for a time slot to book in before booking opened to everyone. It
 * hands out no permit or site: what winners booked is among the reservations.
 */
export interface EarlyAccessLottery {
  applications: number;
  /** First day the winners could book, `YYYY-MM-DD`. */
  bookingFrom: string;
  /** First UTC day someone applied. Absent under 10 applications, as is `lastApplied`. */
  firstApplied?: string;
  lastApplied?: string;
}

/** Everything the packaged file holds for one facility. */
export interface FacilityHistory {
  /** In date order. Absent when there was no draw. */
  earlyAccessLotteries?: EarlyAccessLottery[];
  facilityId: string;
  /** Absent when nobody applied for a permit or ticket by lottery. */
  lottery?: FacilityLottery;
  /** Absent for the few facilities the RIDB export lacks. */
  name?: string;
  /** By inventory type, then month. Empty for a lottery with no booking rows. */
  reservations: BookingMonth[];
}

/** The packaged fiscal year and the first and last arrival date it covers. */
export interface HistoryPeriod {
  arrivalsFrom: string;
  arrivalsTo: string;
  fiscalYear: number;
}

const IsoDate = z.string().regex(/^\d{4}-\d\d-\d\d$/);
const IsoMonth = z.string().regex(/^\d{4}-\d\d$/);
const Count = z.int().positive();
const Days = z.int().nonnegative();

/**
 * The file's layout. Rows are arrays to keep it small, and objects are strict so
 * a column that has no business here can't ride along.
 */
export const BookingHistoryFileSchema = z.strictObject({
  fiscalYear: z.int(),
  arrivalsFrom: IsoDate,
  arrivalsTo: IsoDate,
  /** The reservation archive this was built from, by the ETag its host gave it. */
  source: z.strictObject({ etag: z.string().min(1) }),
  facilities: z.array(
    z.strictObject({
      id: z.string().min(1),
      name: z.string().optional(),
      reservations: z.array(
        z.strictObject({
          type: z.string().min(1),
          months: z.array(
            z.tuple([
              IsoMonth,
              Count,
              /** p10, p25, p50, p75, p90. */
              z.tuple([Days, Days, Days, Days, Days]).nullable(),
              /** Median nights. */
              Days.nullable(),
              /** Busiest booking dates. */
              z.array(z.tuple([IsoDate, Count])).max(3),
            ]),
          ),
        }),
      ),
      lottery: z
        .strictObject({
          /** Month, applications, first and last application date. */
          months: z.array(z.tuple([IsoMonth, Count, IsoDate.nullable(), IsoDate.nullable()])),
          dates: z.array(z.tuple([IsoDate, Count])),
        })
        .optional(),
      /** First day winners could book, applications, first and last application date. */
      earlyAccess: z
        .array(z.tuple([IsoDate, Count, IsoDate.nullable(), IsoDate.nullable()]))
        .min(1)
        .optional(),
    }),
  ),
});
export type BookingHistoryFile = z.infer<typeof BookingHistoryFileSchema>;

interface BookingHistory {
  facilities: ReadonlyMap<string, FacilityHistory>;
  period: HistoryPeriod;
}

type PackedFacility = BookingHistoryFile['facilities'][number];

/** Inventory types a lottery hands out: `PERMIT`, `VEHICLE_PERMIT`, and `TICKET`. */
const ISSUED_BY_LOTTERY = /(?:PERMIT|TICKET)$/;

/** The first and last day someone applied, where the file gives them. */
const applied = (firstApplied: string | null, lastApplied: string | null) => ({
  ...(firstApplied && { firstApplied }),
  ...(lastApplied && { lastApplied }),
});

function unpackFacility({
  earlyAccess,
  id,
  lottery,
  name,
  reservations,
}: PackedFacility): FacilityHistory {
  const rows = reservations.flatMap(({ type, months }) =>
    months.map(([month, bookings, lead, nights, busiest]): BookingMonth => {
      const row: BookingMonth = { inventoryType: type, month, bookings };
      if (lead) {
        const [p10, p25, p50, p75, p90] = lead;
        row.leadDays = { p10, p25, p50, p75, p90 };
      }
      if (nights !== null) row.medianNights = nights;
      if (busiest.length > 0) {
        row.busiestBookingDates = busiest.map(([date, count]) => ({ date, count }));
      }
      return row;
    }),
  );
  const history: FacilityHistory = { facilityId: id, reservations: rows };
  if (name !== undefined) history.name = name;
  if (lottery) {
    history.lottery = {
      applications: lottery.months.reduce((sum, [, applications]) => sum + applications, 0),
      byMonth: lottery.months.map(([month, applications, firstApplied, lastApplied]) => {
        const permitsIssued = rows
          .filter((row) => row.month === month && ISSUED_BY_LOTTERY.test(row.inventoryType))
          .reduce((sum, { bookings }) => sum + bookings, 0);
        return {
          month,
          applications,
          ...(permitsIssued > 0 && { permitsIssued }),
          ...applied(firstApplied, lastApplied),
        };
      }),
      byDate: lottery.dates.map(([date, count]) => ({ date, count })),
    };
  }
  if (earlyAccess) {
    history.earlyAccessLotteries = earlyAccess.map(
      ([bookingFrom, applications, firstApplied, lastApplied]) => ({
        bookingFrom,
        applications,
        ...applied(firstApplied, lastApplied),
      }),
    );
  }
  return history;
}

/** Reads and validates a packaged history file. */
export function loadBookingHistory(
  file: URL | string = new URL('../../../assets/booking-history.json.gz', import.meta.url),
): BookingHistory {
  const json: unknown = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));
  const { fiscalYear, arrivalsFrom, arrivalsTo, facilities } = BookingHistoryFileSchema.parse(json);
  return {
    period: { fiscalYear, arrivalsFrom, arrivalsTo },
    facilities: new Map(facilities.map((facility) => [facility.id, unpackFacility(facility)])),
  };
}

let packaged: BookingHistory | undefined;

function getPackagedHistory(): BookingHistory {
  packaged ??= loadBookingHistory();
  return packaged;
}

/** The packaged history for one facility, or undefined when it holds none. */
export function getHistory(facilityId: string): FacilityHistory | undefined {
  return getPackagedHistory().facilities.get(facilityId);
}

/** Bookings in the packaged fiscal year, lottery applications excluded; undefined when it holds none. */
export function totalBookings(facilityId: string): number | undefined {
  const rows = getHistory(facilityId)?.reservations;
  if (!rows || rows.length === 0) return;
  return rows.reduce((sum, { bookings }) => sum + bookings, 0);
}

/** The packaged fiscal year and its arrival range. */
export function historyPeriod(): HistoryPeriod {
  return getPackagedHistory().period;
}

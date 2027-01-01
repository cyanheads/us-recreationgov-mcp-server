/**
 * @fileoverview Reads how facilities were booked, and their lotteries entered,
 * in the last published fiscal year. It answers from packaged data, so it needs
 * no directory for a facility that data holds, and links booking pages when one
 * is open.
 * @module mcp-server/tools/definitions/get-booking-history.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { findDirectory, getDirectory } from '@/services/directory/directory-store.js';
import { historyPeriod, MIN_DESCRIBED } from '@/services/history/booking-history.js';
import { idsWithoutHistory, LOTTERY_ORDERS, readBookings } from '@/services/query/history-query.js';
import { directoryEnrichment, directoryTrailer, enrichDirectory } from './_enrichment.js';
import { applyLimit, limitSchema, nextOffsetSchema, offsetSchema } from './_page-limit.js';
import { blocks, facts, pageLink, record, table } from './_render.js';
import {
  applyIdCap,
  choice,
  idList,
  monthList,
  offByDefault,
  unreadIds,
} from './_shared-schemas.js';

const reservationSchema = z
  .object({
    inventory_type: z
      .string()
      .describe("The source's name for what was booked, such as CAMPING, PERMIT, or TICKET."),
    month: z
      .string()
      .describe('Arrival month, YYYY-MM. For a tree permit, when the season opened.'),
    bookings: z
      .number()
      .describe(`Bookings for the month. Under ${MIN_DESCRIBED}, only this count is given.`),
    lead_days: z
      .object({
        p10: z.number().describe('A tenth of bookings were made this many days ahead or fewer.'),
        p25: z.number().describe('A quarter were made this many days ahead or fewer.'),
        p50: z.number().describe('The median: half were made earlier than this, half later.'),
        p75: z.number().describe('A quarter were made this many days ahead or more.'),
        p90: z.number().describe('A tenth were made this many days ahead or more.'),
      })
      .optional()
      .describe('Days between booking and arrival. Absent for tree permits.'),
    busiest_booking_dates: z
      .array(
        z
          .object({
            date: z.string().describe('Day the bookings were made, UTC, YYYY-MM-DD.'),
            bookings: z.number().describe('Bookings made that day for this arrival month.'),
          })
          .describe('One day.'),
      )
      .optional()
      .describe('Up to three days with the most bookings made; a release day stands out.'),
    median_nights: z.number().optional().describe('Median length of stay in nights.'),
  })
  .describe('One arrival month of one inventory type.');

const applicationWindow = {
  first_applied: z
    .string()
    .optional()
    .describe(
      `First day someone applied, UTC, YYYY-MM-DD. Withheld below ${MIN_DESCRIBED} applications.`,
    ),
  last_applied: z
    .string()
    .optional()
    .describe(
      `Last day someone applied. In UTC, so it can read a day late. Withheld below ${MIN_DESCRIBED} applications.`,
    ),
};

const lotterySchema = z
  .object({
    applications: z
      .number()
      .describe('Applications in the whole fiscal year, whatever arrival_months says.'),
    by_month: z
      .array(
        z
          .object({
            month: z.string().describe('Month of the first-choice date, YYYY-MM.'),
            applications: z.number().describe('Applications whose first choice is in the month.'),
            permits_issued: z
              .number()
              .optional()
              .describe(
                'Permits or tickets booked for the month by any route. Absent when the source has none, which never means 0.',
              ),
            ...applicationWindow,
            dates_without_applications: z
              .array(z.string())
              .optional()
              .describe(
                "Dates in the month that no application put first, YYYY-MM-DD, between the lottery's first and last date. The source doesn't say whether they were offered. Absent when there are none.",
              ),
          })
          .describe('One month.'),
      )
      .describe('Applications by month.'),
    by_date: z
      .array(
        z
          .object({
            date: z.string().describe('First-choice date, YYYY-MM-DD.'),
            applications: z.number().describe('Applications that put it first.'),
          })
          .describe('One date.'),
      )
      .describe(
        'Applications by first-choice date, one page in the order asked. Only dates with an application; by_month lists the others.',
      ),
    by_date_total: z.number().describe('Dates with an application that match, across all pages.'),
  })
  .describe('Lottery applications.');

const earlyAccessSchema = z
  .object({
    booking_from: z.string().describe('First day the winners could book, YYYY-MM-DD.'),
    applications: z.number().describe('Applications for the draw.'),
    ...applicationWindow,
  })
  .describe('One draw.');

const facilitySchema = z
  .object({
    facility_id: z.string().describe('ID as asked.'),
    name: z
      .string()
      .optional()
      .describe('Facility name from the directory or reservation archive when known.'),
    found: z.boolean().describe('Whether the history or the directory has this facility.'),
    booking_url: z
      .string()
      .optional()
      .describe(
        'Page where a person checks dates and applies. Absent when it has no page today, or no directory is open yet.',
      ),
    reservations: z
      .array(reservationSchema)
      .describe('Bookings by arrival month. Empty when none are on record.'),
    nightly_rates: z
      .array(
        z
          .object({
            raw_type: z.string().describe('Site type in the reservation archive.'),
            nightly_usd: z
              .number()
              .describe(
                'Estimated nightly amount in US dollars, from the increase between the most common one-night and two-night totals.',
              ),
            per_stay_usd: z
              .number()
              .describe(
                'Estimated fixed amount per stay in US dollars. Individual fees cannot be identified.',
              ),
            bookings: z
              .number()
              .describe('Bookings at the most common total for their stay length.'),
            bookings_examined: z
              .number()
              .describe('Undiscounted one- to three-night bookings with positive totals examined.'),
          })
          .describe('One site type with consistent increases in the most common pre-tax totals.'),
      )
      .optional()
      .describe(
        'Whole fiscal year estimates before tax, independent of arrival_months. Cancellations may be included. These are neither current nor seasonal prices.',
      ),
    lottery: lotterySchema
      .optional()
      .describe(
        'Lottery for permits or tickets. Absent when no applications are on record for one.',
      ),
    early_access_lotteries: z
      .array(earlyAccessSchema)
      .optional()
      .describe(
        'Draws for a time to book before booking opened to everyone, in date order, for the whole fiscal year whatever arrival_months says: a draw has no trip month. Counted in neither lottery nor reservations. Absent when none are on record.',
      ),
  })
  .describe('One facility.');

/** The most facilities one call reads. */
const MAX_FACILITIES = 10;

export const getBookingHistoryTool = tool('recreation_get_booking_history', {
  title: 'Get booking history',
  description:
    'Read one past fiscal year of bookings, including monthly lead times, busiest booking days, optional tour breakdowns, and historical campsite rate estimates. For lotteries, see applications by month and first-choice date, permits issued, and when people applied, including early-access draws. No current prices, dates or odds.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({
    get facility_ids() {
      return idList(
        1,
        MAX_FACILITIES,
        `Up to ${MAX_FACILITIES} facility IDs, from recreation_find_campgrounds or recreation_find_facilities.`,
      );
    },
    arrival_months: monthList(
      'Only these calendar months of arrival, 1 to 12, for every month and lottery-date row, including tour months. Default all. nightly_rates always covers the whole fiscal year.',
    ),
    by_tour: offByDefault(
      'Include tours by facility_id with bookings by historical ticket product. Default false. Use recreation_find_tours for duration, effort and steps.',
    ),
    order: choice(
      LOTTERY_ORDERS,
      'date',
      'Order of lottery dates: by date, or by most or fewest applications. Dates without any are in dates_without_applications instead. Default date.',
    ),
    get limit() {
      return limitSchema(undefined, 'Lottery dates per facility');
    },
    offset: offsetSchema.describe(
      'Lottery dates to skip at each facility. Pass next_offset from the last response, with every other input unchanged.',
    ),
  }),
  output: z.object({
    fiscal_year: z.number().describe('Federal fiscal year the record covers.'),
    arrivals_from: z.string().describe('First arrival date covered, YYYY-MM-DD.'),
    arrivals_to: z.string().describe('Last arrival date covered, YYYY-MM-DD.'),
    facilities: z.array(facilitySchema).describe('Facilities in the order asked.'),
    tours: z
      .array(
        z
          .object({
            facility_id: z.string().describe('Facility that sold this product.'),
            tour_id: z
              .string()
              .describe('Historical ticket product ID. It may no longer have a tour record.'),
            name: z
              .string()
              .optional()
              .describe('Tour name when the export matches both product and facility.'),
            booking_url: z
              .string()
              .optional()
              .describe('Tour page when listed under this facility.'),
            reservations: z
              .array(reservationSchema)
              .describe(
                'Bookings for the selected arrival months, also counted in facility totals.',
              ),
          })
          .describe('One historical ticket or timed-entry product.'),
      )
      .optional()
      .describe(
        'Products with bookings in the requested months, grouped by facility in the order asked. Only with by_tour.',
      ),
    next_offset: nextOffsetSchema.describe(
      'Offset of the next page of lottery dates. Absent when no facility has more.',
    ),
    unread_facility_ids: unreadIds('facility_ids'),
  }),
  enrichment: {
    ...directoryEnrichment,
    data_as_of: directoryEnrichment.data_as_of.describe(
      'Date of the RIDB export behind the booking pages and any facility the history lacks, YYYY-MM-DD. The bookings themselves are from fiscal_year.',
    ),
  },
  enrichmentTrailer: directoryTrailer,
  errors: [
    {
      reason: 'directory_not_ready',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The history lacks an ID, and the first build is running.',
      retryable: true,
      recovery:
        'The directory is being built for the first time. Wait the seconds given in retryAfter, then repeat this same call.',
      thrownBy: 'service',
    },
    {
      reason: 'directory_build_failed',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The history lacks an ID, the last build failed, and no directory exists.',
      retryable: true,
      recovery:
        'The next build attempt starts at the time given in this error. Repeat the call after it; if it keeps failing, the operator should read the server log.',
      thrownBy: 'service',
    },
    {
      reason: 'directory_not_built',
      code: JsonRpcErrorCode.ConfigurationError,
      when: 'The history lacks an ID, no directory exists, and automatic building is off.',
      recovery:
        'The operator must run us-recreationgov-build, or set RECREATION_AUTO_BUILD=true and restart the server.',
      thrownBy: 'service',
    },
    {
      reason: 'directory_unwritable',
      code: JsonRpcErrorCode.ConfigurationError,
      when: "The history lacks an ID, and the mirror folder can't be written and holds no directory.",
      recovery:
        'The operator must set RECREATION_MIRROR_DIR to a writable folder and restart the server.',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const { limit, notices } = applyLimit(ctx, input.limit);
    const asked = applyIdCap(ctx, 'facility_ids', input.facility_ids, MAX_FACILITIES);
    // Only an ID the history lacks is worth failing for; a booking link is not.
    const openDirectory = idsWithoutHistory(asked.ids).length > 0 ? getDirectory : findDirectory;
    using directory = await openDirectory(ctx.signal);
    const history = readBookings(directory, {
      facilityIds: asked.ids,
      arrivalMonths: input.arrival_months,
      byTour: input.by_tour,
      order: input.order,
      limit,
      offset: input.offset,
    });
    enrichDirectory(ctx, directory, [...history.notices, ...asked.notices, ...notices]);
    const { arrivalsFrom, arrivalsTo, fiscalYear } = historyPeriod();
    return {
      fiscal_year: fiscalYear,
      arrivals_from: arrivalsFrom,
      arrivals_to: arrivalsTo,
      facilities: history.facilities,
      ...(history.tours.length > 0 && { tours: history.tours }),
      ...(history.nextOffset !== undefined && { next_offset: history.nextOffset }),
      ...(asked.unread.length > 0 && { unread_facility_ids: asked.unread }),
    };
  },

  format: (result) => {
    const summary = facts(
      ['Fiscal year', result.fiscal_year],
      ['Arrivals from', result.arrivals_from],
      ['Arrivals to', result.arrivals_to],
      ['Next offset of lottery dates', result.next_offset],
      ['Unread facility IDs', result.unread_facility_ids],
    );
    const records = result.facilities.map((facility) =>
      blocks(
        record(facility.name ?? facility.facility_id, [
          facts(
            ['Facility ID', facility.facility_id],
            ['Found', facility.found],
            ['Months with bookings', facility.reservations.length],
            ['Booking page', pageLink(facility.booking_url)],
          ),
        ]),
        reservationTable(facility.reservations),
        facility.nightly_rates
          ? blocks(
              '**Whole fiscal year estimates before tax (USD)**',
              table(
                [
                  'Site type',
                  'Nightly',
                  'Per stay',
                  'Bookings at usual totals',
                  'Bookings examined',
                ],
                facility.nightly_rates.map((row) => [
                  row.raw_type,
                  row.nightly_usd,
                  row.per_stay_usd,
                  row.bookings,
                  row.bookings_examined,
                ]),
              ),
            )
          : '',
        ...lotteryBlocks(facility.lottery),
        earlyAccessTable(facility.early_access_lotteries),
      ),
    );
    const tours = (result.tours ?? []).map((tour) =>
      blocks(
        facts(
          ['Facility ID', tour.facility_id],
          ['Historical tour ID', tour.tour_id],
          ['Name', tour.name],
          ['Tour page', pageLink(tour.booking_url)],
        ),
        reservationTable(tour.reservations),
      ),
    );
    return [
      {
        type: 'text',
        text: blocks(
          '## Booking history',
          summary,
          ...records,
          ...(tours.length ? ['## Historical ticket products', ...tours] : []),
        ),
      },
    ];
  },
});

function reservationTable(rows: z.output<typeof facilitySchema>['reservations']): string {
  if (rows.length === 0) return '';
  return blocks(
    '**Bookings by arrival month** (lead days are percentiles of days booked ahead)',
    table(
      [
        'Type',
        'Month',
        'Bookings',
        'Lead days p10',
        'p25',
        'p50',
        'p75',
        'p90',
        'Median nights',
        'Busiest booking days (bookings)',
      ],
      rows.map((row) => [
        row.inventory_type,
        row.month,
        row.bookings,
        row.lead_days?.p10,
        row.lead_days?.p25,
        row.lead_days?.p50,
        row.lead_days?.p75,
        row.lead_days?.p90,
        row.median_nights,
        row.busiest_booking_dates?.map(({ bookings, date }) => `${date} (${bookings})`),
      ]),
    ),
  );
}

function lotteryBlocks(lottery: z.output<typeof lotterySchema> | undefined): string[] {
  if (!lottery) return [];
  return [
    facts(['Lottery applications in the fiscal year', lottery.applications]),
    lottery.by_month.length > 0
      ? table(
          [
            'Month',
            'Applications',
            'Permits issued',
            'First applied (UTC)',
            'Last applied (UTC)',
            'Dates without applications',
          ],
          lottery.by_month.map((row) => [
            row.month,
            row.applications,
            row.permits_issued,
            row.first_applied,
            row.last_applied,
            row.dates_without_applications,
          ]),
        )
      : '',
    facts(['Lottery dates', lottery.by_date_total], ['Shown', lottery.by_date.length]),
    lottery.by_date.length > 0
      ? table(
          ['First-choice date', 'Applications'],
          lottery.by_date.map(({ applications, date }) => [date, applications]),
        )
      : '',
  ];
}

function earlyAccessTable(draws: z.output<typeof earlyAccessSchema>[] | undefined): string {
  if (!draws) return '';
  return blocks(
    '**Early-access lotteries** (draws for a time to book, over the whole fiscal year)',
    table(
      ['Booking from', 'Applications', 'First applied (UTC)', 'Last applied (UTC)'],
      draws.map((draw) => [
        draw.booking_from,
        draw.applications,
        draw.first_applied,
        draw.last_applied,
      ]),
    ),
  );
}

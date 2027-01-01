/**
 * @fileoverview Finds ticketed tours by duration, effort, tour distance, and steps.
 * @module mcp-server/tools/definitions/find-tours.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getDirectory } from '@/services/directory/directory-store.js';
import { TOUR_EFFORTS } from '@/services/directory/types.js';
import { findTours, TOUR_SECTIONS } from '@/services/query/tour-query.js';
import { enrichFinder, finderEnrichment, finderTrailer } from './_enrichment.js';
import {
  applyLimit,
  blankAsUnset,
  limitSchema,
  nextOffsetSchema,
  offsetSchema,
  wholeNumber,
  wrongType,
} from './_page-limit.js';
import { blocks, body, facts, pageLine, pageLink, record, renderCounts } from './_render.js';
import {
  applyIdCap,
  areaIdSchema,
  choiceList,
  idList,
  includeUnlistedSchema,
  nearSchema,
  optionalFlag,
  optionalText,
  placeQuery,
  stateSchema,
  stateSourceSchema,
  unreadIds,
} from './_shared-schemas.js';

const tourSchema = z
  .object({
    tour_id: z.string().describe('Pass in tour_ids to read this tour again.'),
    facility_id: z.string().describe('Ticket or timed-entry facility that runs it.'),
    facility_name: z.string().describe('Name of that facility.'),
    name: z.string().describe('Name as published.'),
    type: z.string().describe('Kind of tour, as the tour_type filter takes it.'),
    states: z.array(z.string()).describe('Two-letter codes. Empty when unknown.'),
    state_source: stateSourceSchema,
    latitude: z
      .number()
      .optional()
      .describe('Decimal degrees north, of the facility; the tour can start elsewhere.'),
    longitude: z.number().optional().describe('Decimal degrees east, of the facility.'),
    duration_minutes: z.number().optional().describe('Length in minutes.'),
    effort: z.enum(TOUR_EFFORTS).optional().describe('Physical effort in three grades.'),
    effort_text: z.string().optional().describe("Physical effort in RIDB's own words."),
    distance_miles: z
      .number()
      .optional()
      .describe('Tour distance in miles. May include travel by boat or vehicle.'),
    steps: z
      .number()
      .optional()
      .describe('Number of steps. Absent when not recorded, which never means none.'),
    accessible: z
      .boolean()
      .describe('true: RIDB marks it accessible. false: not marked, never "not accessible".'),
    hours_text: z.string().optional().describe('Days and hours, in Markdown.'),
    accessibility_text: z.string().optional().describe('Accessibility notes, in Markdown.'),
    description: z.string().optional().describe('What the tour is, in Markdown.'),
    important_information: z.string().optional().describe('Rules and warnings, in Markdown.'),
    amenities: z.string().optional().describe('What is provided, in Markdown.'),
    directions: z.string().optional().describe('Where to meet, in Markdown.'),
    listed: z
      .boolean()
      .optional()
      .describe('Whether it has a Recreation.gov page. Absent while that is unknown.'),
    booking_url: z
      .string()
      .optional()
      .describe('Page where a person checks dates. Absent when it has none.'),
    distance_from_near_miles: z
      .number()
      .optional()
      .describe('Straight-line distance from near to the facility.'),
  })
  .describe(
    'One tour. A trait RIDB does not record is absent, and so is a text that sections leaves out.',
  );

/** The most facilities one call reads by ID. */
const MAX_FACILITIES = 10;
const MAX_TOURS = 500;

export const findToursTool = tool('recreation_find_tours', {
  title: 'Find tours',
  description:
    'Find ticketed tours by ID, duration, effort, tour distance, and number of steps. Tour distance can include travel by boat or vehicle. Request the description and accessibility sections for walking requirements. The result counts tours left out for missing traits.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({
    query: placeQuery(
      'Words from the tour name, type, facility or description. For pages without details, search the facility name, area or kind.',
    ),
    near: nearSchema,
    state: stateSchema,
    area_id: areaIdSchema,
    get facility_ids() {
      return idList(
        0,
        MAX_FACILITIES,
        `Only tours of these facilities: up to ${MAX_FACILITIES} IDs of kind ticket or timed_entry, from recreation_find_facilities.`,
      );
    },
    get tour_ids() {
      return idList(
        0,
        MAX_TOURS,
        `Up to ${MAX_TOURS} tour IDs from a previous result. Intersects with facility_ids and place filters. Only recorded tours can be checked against trait filters.`,
      );
    },
    tour_type: optionalText(
      'Kind of tour, such as Cave Tour, Boat Tour, Historic Tour, Nature Tour, Hike, or Entry Ticket.',
    ),
    effort: choiceList(TOUR_EFFORTS, 'Physical effort. Any one listed is enough.'),
    max_minutes: blankAsUnset(wholeNumber(1).optional()).describe(
      'Longest acceptable tour, in minutes.',
    ),
    max_distance_miles: blankAsUnset(
      z.number(wrongType('Must be a number.')).nonnegative().optional(),
    ).describe('Maximum tour distance in miles, which can include travel by boat or vehicle.'),
    max_steps: blankAsUnset(wholeNumber(0).optional()).describe(
      'Most steps acceptable. A tour marked accessible also passes when it records no step count.',
    ),
    accessible: optionalFlag(
      'true: tours RIDB marks accessible. false: tours not marked, which says nothing about access.',
    ),
    sections: choiceList(
      TOUR_SECTIONS,
      'Parts of each tour to return. Default all; pass basics alone to compare many tours by minutes, miles, and steps without their long texts. basics is every field but the texts and always comes back. query searches descriptions either way.',
    ),
    include_unlisted: includeUnlistedSchema,
    get limit() {
      return limitSchema();
    },
    offset: offsetSchema,
  }),
  output: z.object({
    tours: z.array(tourSchema).describe('Recorded tours on this page.'),
    tours_without_details: z
      .array(
        z
          .object({
            tour_id: z.string().describe('Tour ID from the page list.'),
            facility_id: z.string().describe('Facility ID on the page path.'),
            facility_name: z.string().optional().describe('Facility name when known.'),
            booking_url: z.string().describe('Tour page for checking details and dates.'),
          })
          .describe('A listed tour without a directory record.'),
      )
      .optional()
      .describe(
        'Pages found by ID or place, repeated on every page outside total. Tour traits are unknown, even when filters are set.',
      ),
    total: z.number().describe('Recorded tours that match, across all pages.'),
    next_offset: nextOffsetSchema,
    hidden_unlisted: z
      .number()
      .describe('Matches left out because they are reservable and have no page today.'),
    left_out_unrecorded: z
      .record(z.string(), z.number())
      .describe(
        "By filter: tours that pass every filter they can be judged by, but don't record this value. A tour missing two values counts under both. Empty without effort, max_minutes, max_distance_miles, or max_steps.",
      ),
    unread_facility_ids: unreadIds('facility_ids'),
    unread_tour_ids: unreadIds('tour_ids'),
  }),
  enrichment: finderEnrichment,
  enrichmentTrailer: finderTrailer,
  errors: [
    {
      reason: 'unknown_state',
      code: JsonRpcErrorCode.ValidationError,
      when: 'state matches no state or territory.',
      recovery: 'Pass a two-letter code such as UT, or the full state name, and repeat the call.',
      thrownBy: 'service',
    },
    {
      reason: 'directory_not_ready',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The first build is running.',
      retryable: true,
      recovery:
        'The directory is being built for the first time. Wait the seconds given in retryAfter, then repeat this same call.',
      thrownBy: 'service',
    },
    {
      reason: 'directory_build_failed',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The last build failed and no directory exists.',
      retryable: true,
      recovery:
        'The next build attempt starts at the time given in this error. Repeat the call after it; if it keeps failing, the operator should read the server log.',
      thrownBy: 'service',
    },
    {
      reason: 'directory_not_built',
      code: JsonRpcErrorCode.ConfigurationError,
      when: 'No directory exists and automatic building is off.',
      recovery:
        'The operator must run us-recreationgov-build, or set RECREATION_AUTO_BUILD=true and restart the server.',
      thrownBy: 'service',
    },
    {
      reason: 'directory_unwritable',
      code: JsonRpcErrorCode.ConfigurationError,
      when: "The mirror folder can't be written and holds no directory.",
      recovery:
        'The operator must set RECREATION_MIRROR_DIR to a writable folder and restart the server.',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const { limit, notices } = applyLimit(ctx, input.limit);
    const asked = applyIdCap(ctx, 'facility_ids', input.facility_ids, MAX_FACILITIES);
    const tours = applyIdCap(ctx, 'tour_ids', input.tour_ids, MAX_TOURS);
    using directory = await getDirectory(ctx.signal);
    const page = findTours(directory, {
      query: input.query,
      near: input.near,
      state: input.state,
      area_id: input.area_id,
      facilityIds: asked.ids,
      unreadFacilityIds: asked.unread,
      tourIds: tours.ids,
      tourType: input.tour_type,
      effort: input.effort,
      maxMinutes: input.max_minutes,
      maxDistanceMiles: input.max_distance_miles,
      maxSteps: input.max_steps,
      accessible: input.accessible,
      sections: input.sections,
      includeUnlisted: input.include_unlisted,
      limit,
      offset: input.offset,
    });
    enrichFinder(ctx, directory, {
      ...page,
      notices: [...page.notices, ...asked.notices, ...tours.notices, ...notices],
    });
    return {
      tours: page.tours,
      ...(page.toursWithoutDetails.length > 0 && {
        tours_without_details: page.toursWithoutDetails,
      }),
      total: page.total,
      ...(page.nextOffset !== undefined && { next_offset: page.nextOffset }),
      hidden_unlisted: page.hiddenUnlisted,
      left_out_unrecorded: page.leftOutUnrecorded,
      ...(asked.unread.length > 0 && { unread_facility_ids: asked.unread }),
      ...(tours.unread.length > 0 && { unread_tour_ids: tours.unread }),
    };
  },

  format: (result) => {
    const summary = [
      pageLine(result.tours.length, result.total, result.next_offset),
      facts(
        ['Hidden as unlisted', result.hidden_unlisted],
        ['Left out, value not recorded', renderCounts(result.left_out_unrecorded) || undefined],
        ['Unread facility IDs', result.unread_facility_ids],
        ['Unread tour IDs', result.unread_tour_ids],
      ),
    ].join('  \n');
    const rows = result.tours.map((tour) =>
      blocks(
        record(tour.name, tourLines(tour)),
        body('Description', tour.description),
        body('Accessibility', tour.accessibility_text),
        body('Important information', tour.important_information),
        body('Hours', tour.hours_text),
        body('Amenities', tour.amenities),
        body('Directions', tour.directions),
      ),
    );
    const pages = result.tours_without_details?.map((tour) =>
      facts(
        ['Tour ID', tour.tour_id],
        ['Facility ID', tour.facility_id],
        ['Facility', tour.facility_name],
        ['Booking page', pageLink(tour.booking_url)],
      ),
    );
    return [
      {
        type: 'text',
        text: blocks(
          '## Tours',
          summary,
          ...rows,
          pages ? blocks('## Tour pages without details', ...pages) : '',
        ),
      },
    ];
  },
});

const tourLines = (tour: z.output<typeof tourSchema>): string[] => [
  facts(
    ['Tour ID', tour.tour_id],
    ['Type', tour.type],
    ['Facility', tour.facility_name],
    ['Facility ID', tour.facility_id],
    ['States', tour.states.length > 0 ? tour.states : 'unknown'],
    ['State source', tour.state_source],
    ['Latitude', tour.latitude],
    ['Longitude', tour.longitude],
  ),
  facts(
    ['Minutes', tour.duration_minutes],
    ['Effort', tour.effort],
    ['RIDB effort', tour.effort_text],
    ['Tour distance (miles)', tour.distance_miles],
    ['Steps', tour.steps],
    ['Marked accessible', tour.accessible],
  ),
  facts(
    ['Distance from near (miles)', tour.distance_from_near_miles],
    ['Listed', tour.listed],
    ['Booking page', pageLink(tour.booking_url)],
  ),
];

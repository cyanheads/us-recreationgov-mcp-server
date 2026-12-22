/**
 * @fileoverview Finds campgrounds by place and by what their individual sites offer.
 * @module mcp-server/tools/definitions/find-campgrounds.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getDirectory } from '@/services/directory/directory-store.js';
import { findCampgrounds } from '@/services/query/campground-query.js';
import {
  bookingsEnrichment,
  bookingsTrailer,
  enrichBookings,
  enrichFinder,
  finderEnrichment,
  finderTrailer,
} from './_enrichment.js';
import { applyLimit, limitSchema, nextOffsetSchema, offsetSchema } from './_page-limit.js';
import { facilityLines, facts, pageLine, record, renderCounts } from './_render.js';
import {
  activitySchema,
  agencySchema,
  areaIdSchema,
  choice,
  facilityOutput,
  includeUnlistedSchema,
  nearSchema,
  optionalText,
  SITE_USAGES,
  siteFilterInputs,
  stateSchema,
  toRig,
} from './_shared-schemas.js';

export const findCampgroundsTool = tool('recreation_find_campgrounds', {
  title: 'Find campgrounds',
  description:
    "Find federal campgrounds, cabins, lookouts, yurts, and group sites whose individual sites meet the need: rig type and length, hookups, amps, group size, accessibility. Each result counts the sites that match and those whose fit the published data can't settle. Pass coordinates for a place; this tool does not geocode. Results describe the directory, not open dates.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({
    query: optionalText(
      'Words from the name, keywords, area, or description. Every word must appear.',
    ),
    near: nearSchema,
    state: stateSchema,
    agency: agencySchema,
    area_id: areaIdSchema,
    activity: activitySchema,
    ...siteFilterInputs,
    reservable: z
      .boolean()
      .optional()
      .describe('true: takes reservations on Recreation.gov. false: does not.'),
    usage: choice(
      SITE_USAGES,
      'overnight',
      'Overnight sites, day-use sites such as picnic shelters, or both. Default overnight.',
    ),
    include_unknown_fit: z
      .boolean()
      .default(false)
      .describe(
        'With rig, also return campgrounds with no confirmed site but some whose fit is unknown.',
      ),
    include_unlisted: includeUnlistedSchema,
    get limit() {
      return limitSchema();
    },
    offset: offsetSchema,
  }),
  output: z.object({
    campgrounds: z
      .array(
        z
          .object({
            ...facilityOutput,
            site_count: z
              .number()
              .describe(
                'Public sites of the requested usage. 0 when RIDB publishes no site records.',
              ),
            matching_sites: z
              .number()
              .describe('Sites that pass every filter, with a fit of yes when rig is given.'),
            unknown_fit_sites: z
              .number()
              .optional()
              .describe("With rig: sites that pass the other filters but whose fit isn't settled."),
            site_types: z
              .record(z.string(), z.number())
              .describe('Number of sites by type, adding up to site_count.'),
            electric_sites: z
              .number()
              .optional()
              .describe('Sites with electricity. Absent when RIDB publishes no site records.'),
            max_amps: z.number().optional().describe('Highest amperage published at any site.'),
            longest_matching_limit_ft: z
              .number()
              .optional()
              .describe(
                "Longest limit among the matching sites, in feet: the rig's own, else the maximum vehicle length.",
              ),
          })
          .describe('One campground.'),
      )
      .describe('Campgrounds on this page.'),
    total: z.number().describe('Campgrounds that match, across all pages.'),
    next_offset: nextOffsetSchema,
    hidden_unlisted: z
      .number()
      .describe('Matches left out because they are reservable and have no page today.'),
    unknown_fit_campgrounds: z
      .number()
      .optional()
      .describe('With rig: campgrounds with no confirmed site but some whose fit is unknown.'),
  }),
  enrichment: { ...finderEnrichment, ...bookingsEnrichment },
  enrichmentTrailer: { ...finderTrailer, ...bookingsTrailer },
  errors: [
    {
      reason: 'rig_length_missing',
      code: JsonRpcErrorCode.ValidationError,
      when: 'rig is not a tent and has no length_ft.',
      recovery:
        'Ask how long the rig is, then repeat the call with rig.length_ft. Only a tent needs no length.',
      thrownBy: 'service',
    },
    {
      reason: 'combined_length_too_short',
      code: JsonRpcErrorCode.ValidationError,
      when: 'rig.combined_length_ft is below rig.length_ft.',
      recovery:
        'Pass combined_length_ft as the hitched total, at least as long as rig.length_ft, or leave it out.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_state',
      code: JsonRpcErrorCode.ValidationError,
      when: 'state matches no state or territory.',
      recovery: 'Pass a two-letter code such as UT, or the full state name, and repeat the call.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_agency',
      code: JsonRpcErrorCode.ValidationError,
      when: 'agency matches nothing.',
      recovery:
        'Call recreation_list_reference with topic agencies and pass one of its abbreviations.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_activity',
      code: JsonRpcErrorCode.ValidationError,
      when: 'activity matches nothing.',
      recovery:
        'Call recreation_list_reference with topic activities and pass one of its names or IDs.',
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
    const rig = toRig(input.rig);
    const { limit, notices } = applyLimit(ctx, input.limit);
    using directory = await getDirectory(ctx.signal);
    const page = findCampgrounds(directory, {
      query: input.query,
      near: input.near,
      state: input.state,
      agency: input.agency,
      area_id: input.area_id,
      activity: input.activity,
      reservable: input.reservable,
      includeUnknownFit: input.include_unknown_fit,
      includeUnlisted: input.include_unlisted,
      limit,
      offset: input.offset,
      sites: {
        rig,
        hookups: input.hookups,
        minAmps: input.min_amps,
        siteTypes: input.site_types,
        minPeople: input.min_people,
        accessible: input.accessible,
        petsAllowed: input.pets_allowed,
        usage: input.usage,
      },
    });
    enrichBookings(ctx);
    enrichFinder(ctx, directory, { ...page, notices: [...page.notices, ...notices] });
    return {
      campgrounds: page.campgrounds,
      total: page.total,
      ...(page.nextOffset !== undefined && { next_offset: page.nextOffset }),
      hidden_unlisted: page.hiddenUnlisted,
      ...(page.unknownFitCampgrounds !== undefined && {
        unknown_fit_campgrounds: page.unknownFitCampgrounds,
      }),
    };
  },

  format: (result) => {
    const rows = result.campgrounds.map((campground) =>
      record(campground.name, [
        ...facilityLines(campground),
        facts(
          ['Sites', campground.site_count],
          ['Matching', campground.matching_sites],
          ['Unknown fit', campground.unknown_fit_sites],
          ['By type', renderCounts(campground.site_types) || undefined],
          ['Electric', campground.electric_sites],
          ['Highest amps', campground.max_amps],
          ['Longest matching limit (ft)', campground.longest_matching_limit_ft],
        ),
      ]),
    );
    const summary = [
      pageLine(result.campgrounds.length, result.total, result.next_offset),
      facts(
        ['Hidden as unlisted', result.hidden_unlisted],
        ['Campgrounds with only unknown fit', result.unknown_fit_campgrounds],
      ),
    ].join('  \n');
    return [{ type: 'text', text: ['## Campgrounds', summary, ...rows].join('\n\n') }];
  },
});

/**
 * @fileoverview Finds facilities of every kind by name, place, and topic.
 * @module mcp-server/tools/definitions/find-facilities.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getDirectory } from '@/services/directory/directory-store.js';
import { FACILITY_KINDS } from '@/services/directory/types.js';
import { findFacilities } from '@/services/query/facility-query.js';
import {
  bookedFinderEnrichment,
  bookingsTrailer,
  enrichBookings,
  enrichFinder,
  finderTrailer,
} from './_enrichment.js';
import { nearBesideOrderSchema, orderSchema } from './_order.js';
import { applyLimit, limitSchema, nextOffsetSchema, offsetSchema } from './_page-limit.js';
import { facts, pageLine, record, typedFacilityLines } from './_render.js';
import {
  activitySchema,
  agencySchema,
  areaIdSchema,
  choiceList,
  includeUnlistedSchema,
  optionalText,
  stateSchema,
  typedFacilityOutput,
} from './_shared-schemas.js';

export const findFacilitiesTool = tool('recreation_find_facilities', {
  title: 'Find facilities',
  description:
    'Find any Recreation.gov facility by name, place, or kind: wilderness and river permits, timed entry, tour desks, day passes, Christmas tree permits, venues, visitor centers, trailheads, picnic areas, and boat ramps. For campgrounds by site traits use recreation_find_campgrounds.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({
    query: optionalText(
      'Words from the name, keywords, area, city, kind, description, or the names of its tours and permit entries. Every word must appear.',
    ),
    kinds: choiceList(
      FACILITY_KINDS,
      "Kinds of facility. Any one listed is enough. Some permits are filed as campground, ticket, or timed_entry, so if one doesn't turn up under permit, search again without kinds. Trailheads, picnic areas, and boat ramps are other; find them by name.",
    ),
    near: nearBesideOrderSchema,
    state: stateSchema,
    agency: agencySchema,
    area_id: areaIdSchema,
    activity: activitySchema,
    include_unlisted: includeUnlistedSchema,
    order: orderSchema,
    get limit() {
      return limitSchema();
    },
    offset: offsetSchema,
  }),
  output: z.object({
    facilities: z
      .array(z.object(typedFacilityOutput).describe('One facility.'))
      .describe('Facilities on this page.'),
    total: z.number().describe('Facilities that match, across all pages.'),
    next_offset: nextOffsetSchema,
    hidden_unlisted: z
      .number()
      .describe('Matches left out because they are reservable and have no page today.'),
  }),
  enrichment: bookedFinderEnrichment,
  enrichmentTrailer: { ...finderTrailer, ...bookingsTrailer },
  errors: [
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
    const { limit, notices } = applyLimit(ctx, input.limit);
    using directory = await getDirectory(ctx.signal);
    const page = findFacilities(directory, {
      query: input.query,
      kinds: input.kinds,
      near: input.near,
      state: input.state,
      agency: input.agency,
      area_id: input.area_id,
      activity: input.activity,
      includeUnlisted: input.include_unlisted,
      order: input.order,
      limit,
      offset: input.offset,
    });
    enrichBookings(ctx);
    enrichFinder(ctx, directory, { ...page, notices: [...page.notices, ...notices] });
    return {
      facilities: page.facilities,
      total: page.total,
      ...(page.nextOffset !== undefined && { next_offset: page.nextOffset }),
      hidden_unlisted: page.hiddenUnlisted,
    };
  },

  format: (result) => {
    const rows = result.facilities.map((facility) =>
      record(facility.name, typedFacilityLines(facility)),
    );
    const summary = [
      pageLine(result.facilities.length, result.total, result.next_offset),
      facts(['Hidden as unlisted', result.hidden_unlisted]),
    ].join('  \n');
    return [{ type: 'text', text: ['## Facilities', summary, ...rows].join('\n\n') }];
  },
});

/**
 * @fileoverview Reads full facility records by ID.
 * @module mcp-server/tools/definitions/get-facilities.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getDirectory } from '@/services/directory/directory-store.js';
import { FACILITY_SECTIONS, getFacilities } from '@/services/query/facility-query.js';
import {
  bookingsEnrichment,
  bookingsTrailer,
  directoryEnrichment,
  directoryTrailer,
  enrichBookings,
  enrichDirectory,
} from './_enrichment.js';
import {
  blocks,
  detailBlocks,
  facts,
  record,
  renderCounts,
  typedFacilityLines,
} from './_render.js';
import {
  activitiesOutput,
  applyIdCap,
  choiceList,
  contactOutput,
  idList,
  linksOutput,
  typedFacilityOutput,
  unreadIds,
} from './_shared-schemas.js';

const facilitySchema = z
  .object({
    ...typedFacilityOutput,
    stay_limit: z.string().optional().describe('Longest stay allowed, as published.'),
    last_updated: z
      .string()
      .optional()
      .describe(
        "RIDB's date for the record, YYYY-MM-DD. Most records share one bulk date, so it doesn't show how fresh the text is.",
      ),
    description: z.string().optional().describe('What the place is, in Markdown.'),
    directions: z.string().optional().describe('How to get there, in Markdown.'),
    fees: z
      .string()
      .optional()
      .describe('Fees as the agency wrote them, in Markdown. They can be out of date.'),
    accessibility: z.string().optional().describe('Accessibility notes, in Markdown.'),
    ...contactOutput,
    activities: activitiesOutput,
    links: linksOutput,
    site_summary: z
      .object({
        site_count: z.number().describe('Public sites. 0 when RIDB publishes none.'),
        by_type: z.record(z.string(), z.number()).describe('Number of sites by type.'),
        loops: z
          .array(
            z
              .object({
                name: z.string().describe('Loop, as recreation_find_campsites takes it.'),
                count: z.number().describe('Sites in it.'),
              })
              .describe('One loop.'),
          )
          .describe('Sites by loop. A site that names no loop is not counted here.'),
      })
      .optional()
      .describe('Its individual sites, counted. Absent when not asked for.'),
  })
  .describe('One facility. A field RIDB leaves blank is absent.');

/** The most facilities one call reads. */
const MAX_FACILITIES = 50;

export const getFacilitiesTool = tool('recreation_get_facilities', {
  title: 'Get facilities',
  description:
    'Read full records of facilities by ID: description, directions, fees, contacts, addresses, activities, links, and a summary of sites, entries, and tours. Use it for fees, stay limits, directions, and road or height limits in the description, none of which recreation_find_campgrounds or recreation_find_facilities returns.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({
    get facility_ids() {
      return idList(
        1,
        MAX_FACILITIES,
        `Up to ${MAX_FACILITIES} facility IDs, from recreation_find_campgrounds or recreation_find_facilities.`,
      );
    },
    sections: choiceList(
      FACILITY_SECTIONS,
      'Parts of the record to return. Default all; name a few when reading many facilities, since a full record can run to several thousand words.',
    ),
  }),
  output: z.object({
    facilities: z.array(facilitySchema).describe('Records in the order asked.'),
    not_found: z.array(z.string()).describe('IDs no facility has.'),
    unread_facility_ids: unreadIds('facility_ids'),
  }),
  enrichment: { ...directoryEnrichment, ...bookingsEnrichment },
  enrichmentTrailer: { ...directoryTrailer, ...bookingsTrailer },
  errors: [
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
    const asked = applyIdCap(ctx, 'facility_ids', input.facility_ids, MAX_FACILITIES);
    using directory = await getDirectory(ctx.signal);
    const { facilities, notFound, notices } = getFacilities(directory, {
      facilityIds: asked.ids,
      sections: input.sections,
    });
    enrichBookings(ctx);
    enrichDirectory(ctx, directory, [...notices, ...asked.notices]);
    return {
      facilities,
      not_found: notFound,
      ...(asked.unread.length > 0 && { unread_facility_ids: asked.unread }),
    };
  },

  format: (result) => {
    const records = result.facilities.map((facility) =>
      blocks(
        record(facility.name, [
          ...typedFacilityLines(facility),
          facts(['Stay limit', facility.stay_limit], ['Last updated', facility.last_updated]),
        ]),
        siteLine(facility.site_summary),
        ...detailBlocks(facility),
      ),
    );
    const summary = facts(
      ['Found', result.facilities.length],
      ['Not found', result.not_found.length > 0 ? result.not_found : 'none'],
      ['Unread facility IDs', result.unread_facility_ids],
    );
    return [{ type: 'text', text: blocks('## Facilities', summary, ...records) }];
  },
});

function siteLine(summary: z.output<typeof facilitySchema>['site_summary']): string {
  if (!summary) return '';
  const loops = summary.loops.map(({ count, name }) => `${name} (${count})`).join('; ');
  return facts(
    ['Sites', summary.site_count],
    ['By type', renderCounts(summary.by_type) || undefined],
    ['Loops', loops || undefined],
  );
}

/**
 * @fileoverview Finds national forests, parks, districts, refuges, and lake projects.
 * @module mcp-server/tools/definitions/find-areas.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getDirectory } from '@/services/directory/directory-store.js';
import { AREA_SECTIONS, findAreas } from '@/services/query/area-query.js';
import { enrichFinder, finderEnrichment, finderTrailer } from './_enrichment.js';
import { applyLimit, limitSchema, nextOffsetSchema, offsetSchema } from './_page-limit.js';
import {
  blocks,
  detailBlocks,
  facts,
  pageLine,
  pageLink,
  record,
  renderCounts,
} from './_render.js';
import {
  activitiesOutput,
  activitySchema,
  agencySchema,
  applyIdCap,
  choiceList,
  contactOutput,
  idList,
  lastUpdatedSchema,
  linksOutput,
  nearSchema,
  optionalText,
  stateSchema,
  stateSourceSchema,
  unreadIds,
} from './_shared-schemas.js';

const areaSchema = z
  .object({
    area_id: z
      .string()
      .describe('Area ID, a filter on the campground, facility, and tour finders.'),
    name: z.string().describe('Name as published.'),
    agency: z.string().optional().describe('Abbreviation of the managing agency.'),
    states: z.array(z.string()).describe('Two-letter codes. Empty when unknown.'),
    state_source: stateSourceSchema,
    latitude: z.number().optional().describe('Decimal degrees north, of its centre.'),
    longitude: z.number().optional().describe('Decimal degrees east, of its centre.'),
    distance_miles: z
      .number()
      .optional()
      .describe('Straight-line distance from near to its centre.'),
    facility_counts: z
      .record(z.string(), z.number())
      .describe(
        'Facilities in it by kind, as recreation_find_facilities counts them: reservable ones without a page are left out.',
      ),
    listed: z
      .boolean()
      .optional()
      .describe('Whether it has a Recreation.gov page. Absent while that is unknown.'),
    page_url: z.string().optional().describe('Its Recreation.gov page. Absent when it has none.'),
    stay_limit: z
      .string()
      .optional()
      .describe('With include description: longest stay allowed, as published.'),
    last_updated: lastUpdatedSchema,
    description: z
      .string()
      .optional()
      .describe('With include description: what the area is, in Markdown.'),
    directions: z
      .string()
      .optional()
      .describe('With include description: how to get there, in Markdown.'),
    fees: z
      .string()
      .optional()
      .describe('With include description: fees as the agency wrote them, in Markdown.'),
    ...contactOutput,
    activities: activitiesOutput,
    links: linksOutput,
  })
  .describe('One area.');

/** The most areas one call reads by ID. */
const MAX_AREAS = 50;

export const findAreasTool = tool('recreation_find_areas', {
  title: 'Find areas',
  description:
    'Find national forests, parks, BLM districts, wildlife refuges, and lake projects, with counts of what each contains. The area_id works as a filter on the campground, facility, and tour finders.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({
    query: optionalText('Words from the name, keywords, or description. Every word must appear.'),
    get area_ids() {
      return idList(0, MAX_AREAS, `Up to ${MAX_AREAS} area IDs, to read known areas.`);
    },
    near: nearSchema.describe(
      "Only areas whose centre point is within a distance of a point, nearest first. A large forest's centre can be far from its edge. Geocode a place name first.",
    ),
    state: stateSchema,
    agency: agencySchema,
    activity: activitySchema,
    include: choiceList(
      AREA_SECTIONS,
      'Extra detail for each area. description adds directions, fees, stay limit and the record date (last_updated). contact adds addresses.',
    ),
    get limit() {
      return limitSchema();
    },
    offset: offsetSchema,
  }),
  output: z.object({
    areas: z.array(areaSchema).describe('Areas on this page.'),
    total: z.number().describe('Areas that match, across all pages.'),
    next_offset: nextOffsetSchema,
    not_found: z.array(z.string()).describe('IDs in area_ids that no area has.'),
    unread_area_ids: unreadIds('area_ids'),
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
    const asked = applyIdCap(ctx, 'area_ids', input.area_ids, MAX_AREAS);
    using directory = await getDirectory(ctx.signal);
    const page = findAreas(directory, {
      query: input.query,
      areaIds: asked.ids,
      near: input.near,
      state: input.state,
      agency: input.agency,
      activity: input.activity,
      include: input.include,
      limit,
      offset: input.offset,
    });
    enrichFinder(ctx, directory, {
      ...page,
      notices: [...page.notices, ...asked.notices, ...notices],
    });
    return {
      areas: page.areas,
      total: page.total,
      ...(page.nextOffset !== undefined && { next_offset: page.nextOffset }),
      not_found: page.notFound,
      ...(asked.unread.length > 0 && { unread_area_ids: asked.unread }),
    };
  },

  format: (result) => {
    const summary = [
      pageLine(result.areas.length, result.total, result.next_offset),
      facts(
        ['Not found', result.not_found.length > 0 ? result.not_found : 'none'],
        ['Unread area IDs', result.unread_area_ids],
      ),
    ].join('  \n');
    const rows = result.areas.map((area) =>
      blocks(record(area.name, areaLines(area)), ...detailBlocks(area)),
    );
    return [{ type: 'text', text: blocks('## Areas', summary, ...rows) }];
  },
});

const areaLines = (area: z.output<typeof areaSchema>): string[] => [
  facts(
    ['Area ID', area.area_id],
    ['Agency', area.agency],
    ['States', area.states.length > 0 ? area.states : 'unknown'],
    ['State source', area.state_source],
  ),
  facts(
    ['Distance (miles)', area.distance_miles],
    ['Latitude', area.latitude],
    ['Longitude', area.longitude],
  ),
  facts(
    ['Facilities', renderCounts(area.facility_counts) || 'none'],
    ['Listed', area.listed],
    ['Page', pageLink(area.page_url)],
    ['Stay limit', area.stay_limit],
    ['Last updated', area.last_updated],
  ),
];

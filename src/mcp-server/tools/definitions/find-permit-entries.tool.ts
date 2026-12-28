/**
 * @fileoverview Lists the entry points, zones, and launch segments under permits.
 * @module mcp-server/tools/definitions/find-permit-entries.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getDirectory } from '@/services/directory/directory-store.js';
import { buildSearchQuery } from '@/services/query/fts-query.js';
import { findPermitEntries, PERMIT_ENTRY_SECTIONS } from '@/services/query/permit-entry-query.js';
import { enrichFinder, finderEnrichment, finderTrailer } from './_enrichment.js';
import { applyLimit, limitSchema, nextOffsetSchema, offsetSchema } from './_page-limit.js';
import { blocks, body, facts, pageLine, pageLink, record } from './_render.js';
import {
  applyIdCap,
  choiceList,
  idList,
  includeUnlistedSchema,
  optionalText,
  stateSchema,
  unreadIds,
} from './_shared-schemas.js';

const entrySchema = z
  .object({
    entry_id: z.string().describe('Pass in entry_ids to read this entry again.'),
    facility_id: z.string().describe('Permit it belongs to.'),
    facility_name: z.string().describe('Name of that permit.'),
    name: z.string().describe('Name as published.'),
    type: z
      .string()
      .describe("RIDB's own type, such as Entry Point, Trailhead, River Segment, or Campsite."),
    zone: z.string().optional().describe('Zone it is in.'),
    district: z.string().optional().describe('Ranger district or similar.'),
    town: z.string().optional().describe('Nearest town.'),
    description: z.string().optional().describe('What it is, in Markdown.'),
    important_information: z.string().optional().describe('Rules and warnings, in Markdown.'),
    directions: z.string().optional().describe('How to get there, in Markdown.'),
    parking: z.string().optional().describe('Parking instructions, in Markdown.'),
    latitude: z.number().optional().describe('Decimal degrees north. Most entries have no point.'),
    longitude: z.number().optional().describe('Decimal degrees east.'),
    booking_url: z
      .string()
      .optional()
      .describe("The permit's page, where a person checks dates. Absent when it has none."),
  })
  .describe('One entry. A text is absent when RIDB publishes none or sections leaves it out.');

/** The most permits one call reads by ID. */
const MAX_PERMITS = 10;
const MAX_ENTRIES = 500;

export const findPermitEntriesTool = tool('recreation_find_permit_entries', {
  title: 'Find permit entries',
  description:
    'List the entry points, trailheads, zones, launch segments, and backcountry sites RIDB publishes under a permit, or read selected entries by ID. Most permits publish none. The result gives the count for each permit requested by facility_ids.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({
    get facility_ids() {
      return idList(
        0,
        MAX_PERMITS,
        `Up to ${MAX_PERMITS} permit IDs, from recreation_find_facilities. Needed unless entry_ids, query or state is given.`,
      );
    },
    get entry_ids() {
      return idList(
        0,
        MAX_ENTRIES,
        `Up to ${MAX_ENTRIES} entry IDs from a previous result. Only entries matching the other filters, including facility_ids, are returned.`,
      );
    },
    query: optionalText(
      'Words from the name, type, permit zone, district, town, permit name, or description. Every word must appear.',
    ),
    state: stateSchema,
    sections: choiceList(
      PERMIT_ENTRY_SECTIONS,
      "Parts of each entry to return. Default all; pass basics alone to list many entries, since one permit's texts can run to tens of thousands of words. basics is every field but the texts and always comes back. query searches descriptions either way.",
    ),
    include_unlisted: includeUnlistedSchema,
    get limit() {
      return limitSchema();
    },
    offset: offsetSchema,
  }),
  output: z.object({
    entries: z.array(entrySchema).describe('Entries on this page.'),
    per_facility: z
      .array(
        z
          .object({
            facility_id: z.string().describe('ID as asked.'),
            found: z.boolean().describe('Whether the directory has this facility.'),
            name: z.string().optional().describe('Name as published.'),
            entries_published: z
              .number()
              .describe('Entries RIDB publishes for it, whatever the other filters are.'),
            booking_url: z
              .string()
              .optional()
              .describe('Page where a person checks dates. Absent when it has none.'),
          })
          .describe('One facility.'),
      )
      .describe('One entry per ID read from facility_ids. Empty without facility_ids.'),
    total: z.number().describe('Entries that match, across all pages.'),
    next_offset: nextOffsetSchema,
    hidden_unlisted: z
      .number()
      .describe('Matches left out because their permit is reservable and has no page today.'),
    unread_facility_ids: unreadIds('facility_ids'),
    unread_entry_ids: unreadIds('entry_ids'),
  }),
  enrichment: finderEnrichment,
  enrichmentTrailer: finderTrailer,
  errors: [
    {
      reason: 'scope_missing',
      code: JsonRpcErrorCode.ValidationError,
      when: 'None of facility_ids, entry_ids, query, and state is given.',
      recovery:
        'Pass facility_ids from recreation_find_facilities, entry_ids from an earlier result, a query, or a state.',
    },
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
    const { facility_ids: facilityIds, query, state } = input;
    // A query without a letter or digit counts as unset, so it can't be the only scope.
    const hasQuery = query !== undefined && buildSearchQuery(query) !== undefined;
    if (
      facilityIds.length === 0 &&
      input.entry_ids.length === 0 &&
      state === undefined &&
      !hasQuery
    ) {
      throw ctx.fail(
        'scope_missing',
        query === undefined
          ? 'None of facility_ids, entry_ids, query, and state was given.'
          : 'The query holds no letters or digits. No facility_ids, entry_ids or state was given.',
      );
    }
    const { limit, notices } = applyLimit(ctx, input.limit);
    const asked = applyIdCap(ctx, 'facility_ids', facilityIds, MAX_PERMITS);
    const entries = applyIdCap(ctx, 'entry_ids', input.entry_ids, MAX_ENTRIES);
    using directory = await getDirectory(ctx.signal);
    const page = findPermitEntries(directory, {
      facilityIds: asked.ids,
      unreadFacilityIds: asked.unread,
      entryIds: entries.ids,
      query,
      state,
      sections: input.sections,
      includeUnlisted: input.include_unlisted,
      limit,
      offset: input.offset,
    });
    enrichFinder(ctx, directory, {
      ...page,
      notices: [...page.notices, ...asked.notices, ...entries.notices, ...notices],
    });
    return {
      entries: page.entries,
      per_facility: page.facilities,
      total: page.total,
      ...(page.nextOffset !== undefined && { next_offset: page.nextOffset }),
      hidden_unlisted: page.hiddenUnlisted,
      ...(asked.unread.length > 0 && { unread_facility_ids: asked.unread }),
      ...(entries.unread.length > 0 && { unread_entry_ids: entries.unread }),
    };
  },

  format: (result) => {
    const summary = [
      pageLine(result.entries.length, result.total, result.next_offset),
      facts(
        ['Hidden as unlisted', result.hidden_unlisted],
        ['Unread facility IDs', result.unread_facility_ids],
        ['Unread entry IDs', result.unread_entry_ids],
      ),
    ].join('  \n');
    const facilities = result.per_facility.map(
      (facility) =>
        `- ${facts(
          ['Facility ID', facility.facility_id],
          ['Name', facility.name],
          ['Found', facility.found],
          ['Entries published', facility.entries_published],
          ['Booking page', pageLink(facility.booking_url)],
        )}`,
    );
    const rows = result.entries.map((entry) =>
      blocks(
        record(entry.name, [
          facts(
            ['Entry ID', entry.entry_id],
            ['Permit', entry.facility_name],
            ['Facility ID', entry.facility_id],
          ),
          facts(
            ['Type', entry.type],
            ['Zone', entry.zone],
            ['District', entry.district],
            ['Town', entry.town],
          ),
          facts(
            ['Latitude', entry.latitude],
            ['Longitude', entry.longitude],
            ['Booking page', pageLink(entry.booking_url)],
          ),
        ]),
        body('Description', entry.description),
        body('Important information', entry.important_information),
        body('Directions', entry.directions),
        body('Parking', entry.parking),
      ),
    );
    return [
      { type: 'text', text: blocks('## Permit entries', summary, facilities.join('\n'), ...rows) },
    ];
  },
});

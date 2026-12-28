/**
 * @fileoverview Decodes the values other tools accept and reports what the
 * directory covers, build progress included.
 * @module mcp-server/tools/definitions/list-reference.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getDirectory, getStatus } from '@/services/directory/directory-store.js';
import type { BuildStatus } from '@/services/directory/types.js';
import { historyPeriod } from '@/services/history/booking-history.js';
import { slicePage } from '@/services/query/finder-page.js';
import { joinNames } from '@/services/query/phrasing.js';
import {
  filterEntries,
  type ReferenceEntry,
  readStaticTopic,
  readStoredTopic,
} from '@/services/query/reference-query.js';
import { describePastEnd, type Noun } from '@/services/query/zero-hit.js';
import {
  type DirectoryDates,
  directoryEnrichment,
  directoryTrailer,
  enrichDirectory,
} from './_enrichment.js';
import { applyLimit, limitSchema, nextOffsetSchema, offsetSchema } from './_page-limit.js';
import { facts, pageLine, renderText } from './_render.js';
import { optionalText, requiredChoice } from './_shared-schemas.js';

const TOPICS = [
  'activities',
  'agencies',
  'facility_kinds',
  'site_types',
  'equipment',
  'attributes',
  'coverage',
] as const;

const ENTRIES: Noun = { one: 'entry', many: 'entries' };

/** The campsite attributes a site filter reads, each with the inputs that do. */
const ATTRIBUTE_FILTERS: ReadonlyMap<string, readonly string[]> = new Map([
  ['Accessibility', ['accessible']],
  ['Accessible Occupant Message', ['accessible']],
  ['Driveway Entry', ['driveway_entry']],
  ['Driveway Length', ['rig']],
  ['Electricity Hookup', ['hookups', 'min_amps']],
  ['Full Hookup', ['hookups', 'min_amps']],
  ['Max Num of People', ['min_people', 'party_size']],
  ['Max Num of Vehicles', ['rig']],
  ['Max Vehicle Length', ['rig']],
  ['Min Num of People', ['party_size']],
  ['Pets Allowed', ['pets_allowed']],
  ['Proximity to Water', ['water_proximity']],
  ['Sewer Hookup', ['hookups']],
  ['Site Access', ['rig']],
  ['Site Length', ['rig']],
  ['Tent Pad Length', ['rig']],
  ['Tent Pad Width', ['rig']],
  ['Water Hookup', ['hookups']],
]);

/** An attribute's entry with the filters that read it. One without a filter says nothing. */
function describeAttribute(entry: ReferenceEntry): ReferenceEntry {
  const filters = ATTRIBUTE_FILTERS.get(entry.value);
  if (!filters) return entry;
  const noun = filters.length === 1 ? 'filter' : 'filters';
  return { ...entry, description: `Read by the ${joinNames(filters)} ${noun}.` };
}

const optionalCount = (description: string) => z.number().optional().describe(description);

const coverageSchema = z.object({
  build_state: z
    .enum(['building', 'ready', 'refreshing', 'failed', 'off'])
    .describe(
      'building: no directory yet. ready: answering. refreshing: answering while a newer one is built. failed: none, and the last build failed. off: none, and automatic building is off.',
    ),
  fiscal_year: z.number().describe('Fiscal year of the packaged booking history.'),
  phase: z
    .enum(['downloading', 'loading', 'indexing'])
    .optional()
    .describe('Step of the running build.'),
  bytes_done: optionalCount('Bytes downloaded by the running build.'),
  bytes_total: optionalCount('Bytes the running build has to download.'),
  last_error: z.string().optional().describe('Why the last build or refresh failed.'),
  next_attempt_at: z.string().optional().describe('When the next attempt starts, ISO 8601.'),
  export_date: z.string().optional().describe('Date of the RIDB export, YYYY-MM-DD.'),
  sitemap_date: z.string().optional().describe('Date of the oldest page list, YYYY-MM-DD.'),
  sitemap_types_loaded: optionalCount('Page lists read.'),
  sitemap_types_total: optionalCount('Page lists there are.'),
  facilities: optionalCount('Facilities in the directory.'),
  campsites: optionalCount('Campsites in the export, sites held for management included.'),
  areas: optionalCount('Recreation areas in the directory.'),
  campgrounds_without_coordinates: optionalCount("Campgrounds near can't place."),
  campgrounds_without_sites: optionalCount('Campgrounds without public site records.'),
  facilities_without_state: optionalCount("Facilities the state filter can't match."),
  facilities_without_agency: optionalCount("Facilities the agency filter can't match."),
  entries_without_facility: optionalCount(
    'Permit entries dropped because their permit is not in the export.',
  ),
});
type Coverage = z.output<typeof coverageSchema>;

export const listReferenceTool = tool('recreation_list_reference', {
  title: 'List reference values',
  description:
    'Decode the values other tools accept, list the attributes RIDB records about campsites, and report what the directory covers.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({
    topic: requiredChoice(
      TOPICS,
      'What to list. attributes lists what RIDB records about campsites and says which site filter reads each; one without a filter is read with include: ["attributes"] on recreation_find_campsites. coverage reports the data dates, counts, gaps, and build progress, and answers during the first build.',
    ),
    filter: optionalText(
      'Match every word in any order against names, IDs or aliases. Activity names ignore case, punctuation and spacing.',
    ),
    get limit() {
      return limitSchema(100);
    },
    offset: offsetSchema,
  }),
  output: z.object({
    topic: z.enum(TOPICS).describe('The topic asked for.'),
    entries: z
      .array(
        z
          .object({
            value: z.string().describe('What to pass to other tools, or the published name.'),
            label: z.string().optional().describe('Its name, also accepted where value is.'),
            description: z
              .string()
              .optional()
              .describe('What it means, or for an attribute, the site filters that read it.'),
            aliases: z.array(z.string()).optional().describe('Other spellings accepted.'),
            count: z
              .number()
              .optional()
              .describe('Facilities and areas with it, or campsites for attributes.'),
          })
          .describe('One entry.'),
      )
      .describe('Entries on this page. Empty for coverage.'),
    total: z.number().describe('Entries that match, across all pages.'),
    next_offset: nextOffsetSchema,
    coverage: coverageSchema.optional().describe('Only for topic coverage.'),
  }),
  enrichment: directoryEnrichment,
  enrichmentTrailer: directoryTrailer,
  errors: [
    {
      reason: 'directory_not_ready',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The topic needs the directory, and the first build is running.',
      retryable: true,
      recovery:
        'The directory is being built for the first time. Wait the seconds given in retryAfter, then repeat this same call.',
      thrownBy: 'service',
    },
    {
      reason: 'directory_build_failed',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The topic needs the directory, the last build failed, and no directory exists.',
      retryable: true,
      recovery:
        'The next build attempt starts at the time given in this error. Repeat the call after it; if it keeps failing, the operator should read the server log.',
      thrownBy: 'service',
    },
    {
      reason: 'directory_not_built',
      code: JsonRpcErrorCode.ConfigurationError,
      when: 'The topic needs the directory, no directory exists, and automatic building is off.',
      recovery:
        'The operator must run us-recreationgov-build, or set RECREATION_AUTO_BUILD=true and restart the server.',
      thrownBy: 'service',
    },
    {
      reason: 'directory_unwritable',
      code: JsonRpcErrorCode.ConfigurationError,
      when: "The topic needs the directory, and the mirror folder can't be written and holds no directory.",
      recovery:
        'The operator must set RECREATION_MIRROR_DIR to a writable folder and restart the server.',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const { filter, offset, topic } = input;
    const { limit, notices } = applyLimit(ctx, input.limit);
    if (topic === 'coverage') {
      const status = await getStatus();
      const { directory } = status;
      enrichDirectory(
        ctx,
        directory && { dataAsOf: directory.exportDate, sitemapDate: directory.sitemapDate },
        [...(filter ? ['filter does not apply to coverage, so it was ignored.'] : []), ...notices],
      );
      return { topic, entries: [], total: 0, coverage: toCoverage(status) };
    }

    let all: ReferenceEntry[];
    let dates: DirectoryDates | undefined;
    if (topic === 'activities' || topic === 'agencies' || topic === 'attributes') {
      using directory = await getDirectory(ctx.signal);
      all = readStoredTopic(directory.handle, topic);
      if (topic === 'attributes') all = all.map(describeAttribute);
      dates = { dataAsOf: directory.dataAsOf, sitemapDate: directory.sitemapDate };
    } else {
      all = readStaticTopic(topic);
    }
    // Without a letter or digit there is no word to look for, so the filter counts as unset.
    const hasWords = filter !== undefined && /[\p{L}\p{N}]/u.test(filter);
    const matches = hasWords ? filterEntries(all, filter, topic) : all;
    const { page: entries, nextOffset } = slicePage(matches, offset, limit);
    enrichDirectory(ctx, dates, [
      ...(filter !== undefined && !hasWords
        ? ['The filter holds no letters or digits, so it was left out.']
        : []),
      ...(matches.length === 0
        ? [`No entry of ${topic} matched "${filter}". Without filter, ${all.length} are listed.`]
        : []),
      ...(matches.length > 0 && entries.length === 0
        ? [describePastEnd(offset, matches.length, ENTRIES)]
        : []),
      ...notices,
    ]);
    return {
      topic,
      entries,
      total: matches.length,
      ...(nextOffset !== undefined && { next_offset: nextOffset }),
    };
  },

  format: (result) => {
    const coverage = result.coverage
      ? coverageFacts(result.coverage).map((line) => `- ${line}`)
      : [];
    const entries = result.entries.map(({ aliases, count, description, label, value }) => {
      const detail = facts(
        ['Name', label],
        ['Meaning', description],
        ['Also accepted', aliases],
        ['Count', count],
      );
      return `- **${renderText(value)}**${detail ? ` · ${detail}` : ''}`;
    });
    const text = [
      `## Reference: ${result.topic}`,
      coverage.join('\n'),
      // Coverage has none, and `Shown: 0` below its counts would read as no data.
      result.topic === 'coverage'
        ? facts(['Reference entries', result.total])
        : pageLine(result.entries.length, result.total, result.next_offset),
      entries.join('\n'),
    ];
    return [{ type: 'text', text: text.filter((part) => part !== '').join('\n\n') }];
  },
});

function toCoverage(status: BuildStatus): Coverage {
  const { bytesDone, bytesTotal, directory, lastError, nextAttemptAt, phase, state } = status;
  return {
    build_state: state,
    fiscal_year: historyPeriod().fiscalYear,
    phase,
    bytes_done: bytesDone,
    bytes_total: bytesTotal,
    last_error: lastError,
    next_attempt_at: nextAttemptAt,
    ...(directory && {
      export_date: directory.exportDate,
      sitemap_date: directory.sitemapDate,
      sitemap_types_loaded: directory.sitemapFilesRead,
      sitemap_types_total: directory.sitemapFilesExpected,
      facilities: directory.counts.facilities,
      campsites: directory.counts.campsites,
      areas: directory.counts.areas,
      campgrounds_without_coordinates: directory.counts.campgroundsWithoutCoordinates,
      campgrounds_without_sites: directory.counts.campgroundsWithoutSites,
      facilities_without_state: directory.counts.facilitiesWithoutState,
      facilities_without_agency: directory.counts.facilitiesWithoutAgency,
      entries_without_facility: directory.counts.entriesWithoutFacility,
    }),
  };
}

const coverageFacts = (coverage: Coverage): string[] =>
  Object.entries(coverage).flatMap(([name, value]) => {
    const words = name.replaceAll('_', ' ');
    const line = facts([`${words.charAt(0).toUpperCase()}${words.slice(1)}`, value]);
    return line ? [line] : [];
  });

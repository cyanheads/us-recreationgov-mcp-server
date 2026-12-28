/**
 * @fileoverview The context every response carries beside its rows: attribution,
 * the dates of the data, and one notice built from everything worth saying.
 * @module mcp-server/tools/definitions/_enrichment
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import type { Directory } from '@/services/directory/directory-store.js';
import { SITE_URL } from '@/services/directory/types.js';
import { historyPeriod } from '@/services/history/booking-history.js';
import type { AppliedFilters, SortedBy } from '@/services/query/filters.js';
import { renderAppliedFilters, renderText } from './_render.js';

const ATTRIBUTION = `Data Source: Recreation.gov, ${SITE_URL}`;

const STALE_AFTER_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** On every tool. */
export const directoryEnrichment = {
  attribution: z.string().describe('Credit to pass on with the data.'),
  data_as_of: z.iso
    .date()
    .optional()
    .describe('Date of the RIDB export the answer comes from, YYYY-MM-DD.'),
  sitemap_date: z.iso
    .date()
    .optional()
    .describe('Date of the oldest page list behind listed, YYYY-MM-DD.'),
  notice: z
    .string()
    .optional()
    .describe('What was left out or needs confirming, and what to change next.'),
};

const SORTED_BY = ['distance', 'relevance', 'name'] as const satisfies readonly SortedBy[];
const SORTED_BY_TEXT =
  'The order of the rows. relevance puts records matching the most query words in their name, area or facility name, permit zones and kind first. Ties favor the record’s own name.';

/** Also on the tools that list records. */
export const finderEnrichment = {
  ...directoryEnrichment,
  sorted_by: z.enum(SORTED_BY).describe(SORTED_BY_TEXT),
  applied_filters: z
    .record(
      z.string(),
      z.union([
        z.boolean(),
        z.number(),
        z.string(),
        z.array(z.string()),
        z.record(z.string(), z.union([z.boolean(), z.number(), z.string()])),
      ]),
    )
    .describe('The filters as they ran, after names and aliases were resolved.'),
};

/** Also on the tools whose rows carry `bookings_fy`. */
export const bookingsEnrichment = {
  bookings_fiscal_year: z.number().describe('The federal fiscal year bookings_fy counts.'),
};

/** On the finders whose rows carry `bookings_fy`, which `order` can sort by. */
export const bookedFinderEnrichment = {
  ...finderEnrichment,
  ...bookingsEnrichment,
  sorted_by: z
    .enum([...SORTED_BY, 'bookings_fy'])
    .describe(`${SORTED_BY_TEXT} bookings_fy puts the highest first and records without one last.`),
};

/** How the fields above read in `content[]`. Spread the ones the tool declares. */
export const directoryTrailer = {
  attribution: { render: renderText },
  data_as_of: { label: 'Directory as of' },
  sitemap_date: { label: 'Page lists as of' },
  // Not the framework's quotation: only agency text is quoted.
  notice: { render: (notice: string | undefined) => `**Notice:** ${renderText(notice ?? '')}` },
};
export const finderTrailer = {
  ...directoryTrailer,
  sorted_by: { label: 'Sorted by' },
  applied_filters: { render: renderAppliedFilters },
};
export const bookingsTrailer = { bookings_fiscal_year: { label: 'Bookings are for fiscal year' } };

/** The dates of a directory, as an open one or its status gives them. */
export interface DirectoryDates {
  dataAsOf: string;
  sitemapDate?: string | undefined;
}

/**
 * Writes the fields of {@link directoryEnrichment}. Call it once per response,
 * with every notice: a later call would replace the first one's.
 *
 * @param dates Undefined for an answer that needs no directory.
 */
export function enrichDirectory(
  ctx: Context,
  dates: DirectoryDates | undefined,
  notices: readonly string[],
): void {
  const sentences = [...notices];
  ctx.enrich({ attribution: ATTRIBUTION });
  if (dates) {
    ctx.enrich({
      data_as_of: dates.dataAsOf,
      ...(dates.sitemapDate !== undefined && { sitemap_date: dates.sitemapDate }),
    });
    const ageDays = Math.floor((Date.now() - Date.parse(dates.dataAsOf)) / DAY_MS);
    if (ageDays > STALE_AFTER_DAYS) {
      sentences.push(`This directory is ${ageDays} days old, so recent changes may be missing.`);
    }
  }
  if (sentences.length > 0) ctx.enrich.notice(sentences.join(' '));
}

/** Writes the fields of {@link finderEnrichment}. */
export function enrichFinder(
  ctx: Context,
  directory: Directory,
  {
    applied,
    notices,
    sortedBy,
  }: { applied: AppliedFilters; notices: readonly string[]; sortedBy: SortedBy },
): void {
  ctx.enrich({ applied_filters: applied, sorted_by: sortedBy });
  enrichDirectory(ctx, directory, [...notices, ...describePageLists(directory)]);
}

/** Writes the field of {@link bookingsEnrichment}. */
export const enrichBookings = (ctx: Context) =>
  ctx.enrich({ bookings_fiscal_year: historyPeriod().fiscalYear });

/** Until every page list has been read, a record without a page can't be told from a listed one. */
function describePageLists({ sitemapFilesExpected, sitemapFilesRead }: Directory): string[] {
  if (sitemapFilesRead === sitemapFilesExpected) return [];
  const progress =
    sitemapFilesExpected === undefined
      ? 'not read yet'
      : `${sitemapFilesRead} of ${sitemapFilesExpected} files read`;
  return [`Recreation.gov's page list is incomplete (${progress}), so retired records may appear.`];
}

/**
 * @fileoverview Counts, names, and distances as they read in a notice. Notices
 * are plain text; the trailer in `_enrichment.ts` escapes them for Markdown.
 * @module services/query/phrasing
 */

/** `1 campground matches`, `1,204 campgrounds match`. */
export const plural = (count: number, one: string, many: string) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

/** `A`, `A and B`, `A, B, and C`. */
export const joinNames = (names: readonly string[], conjunction: 'and' | 'or' = 'and') =>
  new Intl.ListFormat('en', {
    type: conjunction === 'and' ? 'conjunction' : 'disjunction',
  }).format(names);

/** Miles to one decimal, the precision results carry. */
export const roundMiles = (miles: number) => Math.round(miles * 10) / 10;

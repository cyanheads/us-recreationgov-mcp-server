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

/** Characters of a published name a notice repeats. Two in a thousand facilities have a longer one. */
const MAX_NAME_LENGTH = 80;

/**
 * A published name as a notice repeats it: in quotation marks, on one line, and
 * cut when long, so that nothing in it reads as the notice's own words.
 */
export function quoteName(name: string): string {
  const characters = Array.from(name.replace(/\s+/g, ' ').replaceAll('"', "'"));
  const isLong = characters.length > MAX_NAME_LENGTH;
  return `"${isLong ? `${characters.slice(0, MAX_NAME_LENGTH - 1).join('')}…` : characters.join('')}"`;
}

/** Miles to one decimal, the precision results carry. */
export const roundMiles = (miles: number) => Math.round(miles * 10) / 10;

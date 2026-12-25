/**
 * @fileoverview Counts, names, and distances as they read in a notice. Notices
 * are plain text; the trailer in `_enrichment.ts` escapes them for Markdown.
 * @module services/query/phrasing
 */

/** `1 campground matches`, `1,204 campgrounds match`. */
export const plural = (count: number, one: string, many: string) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

/** `a 30 ft trailer`, `an 8 ft tent`, `an 18 ft van`: a number takes the article it is read with. */
export const withArticle = (text: string) =>
  `${/^(?:8|1[18](?!\d))/.test(text) ? 'an' : 'a'} ${text}`;

/** `A`, `A and B`, `A, B, and C`. */
export const joinNames = (names: readonly string[], conjunction: 'and' | 'or' = 'and') =>
  new Intl.ListFormat('en', {
    type: conjunction === 'and' ? 'conjunction' : 'disjunction',
  }).format(names);

/** Characters of a published name a notice repeats. Two in a thousand facilities have a longer one. */
const MAX_NAME_LENGTH = 80;

/**
 * A published name as a notice repeats it, without the quotation marks: on one
 * line, its own quotes single, and cut when long. Printing the result again
 * changes nothing, so a name a caller copies compares equal to the published one.
 */
export function printedName(name: string): string {
  const characters = Array.from(name.replace(/\s+/g, ' ').replaceAll('"', "'"));
  return characters.length > MAX_NAME_LENGTH
    ? `${characters.slice(0, MAX_NAME_LENGTH - 1).join('')}…`
    : characters.join('');
}

/** {@link printedName} in quotation marks, so that nothing in it reads as the notice's own words. */
export const quoteName = (name: string) => `"${printedName(name)}"`;

/** Miles to one decimal, the precision results carry. */
export const roundMiles = (miles: number) => Math.round(miles * 10) / 10;

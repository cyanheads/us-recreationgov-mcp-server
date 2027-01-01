/**
 * @fileoverview The order of a text search. `bm25()` alone puts a place someone
 * named below others, because it counts a long description against a record. So
 * these come first, in turn:
 *
 * 1. more of the words in the record's name, its place's name, permit zones and kind together;
 * 2. more of the words in its own name;
 * 3. a name that holds the words side by side, as typed;
 * 4. of names that hold any, the one with the fewest words, so that a
 *    campground precedes its group camp and its picnic shelter;
 * 5. of those, when the query says campground, one that says it too.
 *
 * `bm25()` orders the rest, which is every record when no name holds a word.
 * @module services/query/relevance
 */

import type { SqlValue } from '@cyanheads/mcp-ts-core/mirror';
import { rankSql, SEARCH_INDEXES, type SearchTable } from '@/services/directory/schema.js';
import { type SearchQuery, tellingTerms, within } from './fts-query.js';

/** SQL that keeps a query's matches, and orders them. */
export interface Relevance {
  /** Goes after the finder's own joins, and takes {@link params}. */
  joins: string;
  orderBy: string;
  params: readonly SqlValue[];
}

/** How many of a list of FTS5 expressions each record matches. */
const joinCounts = (alias: string, search: SearchTable, table: string) => `
  LEFT JOIN (SELECT ${search}.rowid AS doc, COUNT(*) AS words
    FROM json_each(?) AS term CROSS JOIN ${search}
    WHERE ${search} MATCH term.value GROUP BY doc) AS ${alias} ON ${alias}.doc = ${table}.rowid`;

/** @param table The table the index is of, whose `name` is compared. */
export function relevanceOf(search: SearchTable, table: string, query: SearchQuery): Relevance {
  const terms = tellingTerms(query);
  const eachWithin = (columns: readonly string[]) =>
    JSON.stringify(terms.map(({ match, state }) => within(columns, state?.literal ?? match)));
  const { together } = query;
  const name = `TRIM(${table}.name)`;
  const asksForCampground = query.terms.some(({ isGeneric }) => isGeneric);
  const saysCampground = `${name} LIKE '%campground%'`;
  const nameWords = `LENGTH(${name}) - LENGTH(REPLACE(${name}, ' ', '')) - (${saysCampground})`;
  const rankEntries = search === 'entry_fts';
  const scores = (index: SearchTable) =>
    `SELECT rowid AS doc, ${rankSql(index)} AS rank FROM ${index} WHERE ${index} MATCH ?`;
  return {
    joins: `
  JOIN (${scores(search)}) AS hit ON hit.doc = ${table}.rowid
  ${rankEntries ? `LEFT JOIN (${scores('entry_rank_fts')}) AS by_text ON by_text.doc = hit.doc` : ''}
  ${joinCounts('placed', search, table)}
  ${joinCounts('named', search, table)}
  ${together ? `LEFT JOIN (SELECT rowid AS doc FROM ${search} WHERE ${search} MATCH ?) AS together ON together.doc = ${table}.rowid` : ''}`,
    params: [
      query.match,
      ...(rankEntries ? [query.match] : []),
      eachWithin(SEARCH_INDEXES[search].identityColumns),
      eachWithin(['name']),
      ...(together ? [within(['name'], together)] : []),
    ],
    orderBy: `COALESCE(placed.words, 0) DESC, COALESCE(named.words, 0) DESC,
      ${together ? '(together.doc IS NOT NULL) DESC,' : ''}
      CASE WHEN named.words > 0 THEN ${nameWords} END,
      ${asksForCampground ? `CASE WHEN named.words > 0 THEN ${saysCampground} END DESC,` : ''}
      ${rankEntries ? 'COALESCE(by_text.rank, hit.rank)' : 'hit.rank'}, ${table}.id`,
  };
}

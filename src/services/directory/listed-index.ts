/**
 * @fileoverview Answers whether a record has a Recreation.gov page, from the
 * stored page lists. Absence means unlisted only once every file the sitemap
 * index names has been read.
 * @module services/directory/listed-index
 */

import type { ListedPages } from './current-files.js';
import type { ListedKind, ListedState } from './types.js';

/** `/ticket/{facilityId}/ticket/{tourId}`, and the same under `/timed-entry/`. */
const TOUR_PATH = /^\/(?:ticket|timed-entry)\/[^/]+\/ticket\/[^/]+$/;

/** What a page path is about. The path decides, since sitemap types and facility kinds don't line up. */
function pageKind(path: string): ListedKind {
  if (path.startsWith('/gateways/')) return 'area';
  return TOUR_PATH.test(path) ? 'tour' : 'facility';
}

/** Facility segment of a path classified by TOUR_PATH, for both ticket and timed-entry pages. */
export function tourParent(path: string): string {
  return path.slice(path.indexOf('/', 1) + 1, path.lastIndexOf('/ticket/'));
}

/** One version of `listed.json`, indexed by record. */
export class ListedIndex {
  /** Files the sitemap index names; undefined before the first one was read. */
  readonly filesExpected: number | undefined;
  readonly filesRead: number;
  /** Oldest date among the sets in use, YYYY-MM-DD. */
  readonly sitemapDate: string | undefined;
  readonly #paths: Record<ListedKind, Map<string, string>> = {
    area: new Map(),
    facility: new Map(),
    tour: new Map(),
  };

  /** Known paths by tour ID, including pages without a corresponding export row. */
  readonly tourPaths: ReadonlyMap<string, string> = this.#paths.tour;

  constructor(pages: ListedPages | undefined) {
    const files = Object.values(pages?.files ?? {});
    this.filesExpected = pages?.expected.length;
    this.filesRead = files.length;
    this.sitemapDate = files
      .map(({ readAt }) => readAt.slice(0, 10))
      .sort()
      .at(0);
    for (const path of files.flatMap(({ paths }) => paths)) {
      this.#paths[pageKind(path)].set(path.slice(path.lastIndexOf('/') + 1), path);
    }
  }

  lookup(kind: ListedKind, id: string): ListedState {
    const path = this.#paths[kind].get(id);
    if (path !== undefined) return { state: 'listed', path };
    return { state: this.filesRead === this.filesExpected ? 'unlisted' : 'unknown' };
  }
}

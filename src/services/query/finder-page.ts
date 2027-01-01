/**
 * @fileoverview One page of a finder whose filters all run in SQL: the records
 * on it, the counts around it, and what the caller should know. The finder then
 * reads the full rows of the page.
 * @module services/query/finder-page
 */

import type { Directory } from '@/services/directory/directory-store.js';
import {
  type AppliedFilters,
  type Candidate,
  type Finder,
  type PlaceFilters,
  type RecordOrder,
  readCandidates,
  readNearMisses,
  type SortedBy,
  sortedBy,
  sortOut,
} from './filters.js';
import type { Rerun } from './spelling.js';
import {
  asNearMisses,
  describeHidden,
  describeOtherName,
  describePastEnd,
  describeUnplaced,
  describeZeroHit,
  type Noun,
} from './zero-hit.js';

/** The part of a page every finder returns, beside its rows. */
export interface FinderPage {
  applied: AppliedFilters;
  hiddenUnlisted: number;
  nextOffset?: number;
  notices: string[];
  sortedBy: SortedBy;
  total: number;
}

/** What to page, and how to talk about it. */
export interface FinderRun {
  /** What `filters` let through, when the finder narrowed it further. Read when absent. */
  candidates?: readonly Candidate[];
  filters: PlaceFilters;
  finder: Finder;
  includeUnlisted: boolean;
  /** Set when a notice of the finder's own already says why nothing can match. */
  isExplained?: boolean;
  limit: number;
  noun: Noun;
  offset: number;
  /** Absent for the finder's own order. */
  order?: RecordOrder | undefined;
  /** ID filters in the order to relax them. */
  pinned?: readonly string[] | undefined;
}

/** The items on one page, and where the next starts when more follow. */
export function slicePage<T>(
  items: readonly T[],
  offset: number,
  limit: number,
): { nextOffset?: number; page: T[] } {
  const page = items.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  return { page, ...(page.length > 0 && nextOffset < items.length && { nextOffset }) };
}

/** Runs the search. `records` are the page's, in order; `shown` are all that match. */
export function readFinderPage(
  directory: Directory,
  run: FinderRun,
): FinderPage & { candidates: readonly Candidate[]; records: Candidate[]; shown: Candidate[] } {
  const { filters, finder, includeUnlisted, isExplained, limit, noun, offset, order } = run;
  const candidates = run.candidates ?? readCandidates(directory, finder, filters, run);
  const { hidden, shown, unplaced } = sortOut(candidates);
  const { page: records, nextOffset } = slicePage(shown, offset, limit);
  // A finder that passes `candidates` keeps just those that pass `filters`, so this finds what it would.
  const rerun: Rerun = (search, others) => {
    const kept = others === 'none' ? { ...filters, near: undefined, sql: [] } : filters;
    const searched = { ...kept, search };
    return readCandidates(directory, finder, searched, { includeUnlisted, isSorted: false });
  };
  return {
    applied: { ...filters.applied, ...(includeUnlisted && { include_unlisted: true }) },
    candidates,
    hiddenUnlisted: hidden.length,
    ...(nextOffset !== undefined && { nextOffset }),
    records,
    shown,
    sortedBy: sortedBy(filters, order),
    total: shown.length,
    notices: [
      ...filters.notices,
      ...describeHidden(directory, finder, hidden, noun),
      ...(shown.length === 0 && !isExplained
        ? explainNoMatch(directory, run, rerun, hidden.length)
        : []),
      ...(shown.length > 0 && records.length === 0
        ? [describePastEnd(offset, shown.length, noun)]
        : []),
      ...(shown.length > 0
        ? describeOtherName(filters, noun, shown, { directory, finder, matched: candidates, rerun })
        : []),
      ...describeUnplaced(unplaced, noun),
    ],
  };
}

function explainNoMatch(
  directory: Directory,
  run: FinderRun,
  rerun: Rerun,
  hiddenMatches: number,
): string[] {
  const { filters, finder, noun, pinned } = run;
  const misses = readNearMisses(directory, finder, filters, run);
  return describeZeroHit({
    directory,
    filters,
    finder,
    hiddenMatches,
    misses: asNearMisses(misses.filter(({ isHidden }) => !isHidden)),
    noun,
    pinned,
    rerun,
  });
}

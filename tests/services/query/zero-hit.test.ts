/**
 * @fileoverview Tests for explaining an empty answer: which filter it suggests
 * dropping, the nearest record that passes the rest, and what each word matches
 * alone. Near misses are made up; names and word counts come from the fixture.
 * @module tests/services/query/zero-hit.test
 */

import { describe, expect, it } from 'vitest';
import { type Directory, getDirectory } from '@/services/directory/directory-store.js';
import type { Candidate, Finder, PlaceFilters } from '@/services/query/filters.js';
import { buildSearchQuery } from '@/services/query/fts-query.js';
import {
  asNearMisses,
  describeHidden,
  describePastEnd,
  describeUnplaced,
  describeZeroHit,
  type NearMiss,
  type ZeroHitContext,
} from '@/services/query/zero-hit.js';
import { addCampgrounds, useDirectory } from '../../tools/harness.js';

const NOUN = { one: 'campground', many: 'campgrounds' };
const FINDER: Finder = {
  table: 'facility',
  place: 'facility',
  from: 'facility',
  scope: "facility.kind = 'campground'",
  search: 'facility_fts',
};
const PINEGROVE = '232147';
const LOOK_ROCK = '10207636';
const UPPER_PINES = '232447';
const NEAR = { latitude: 35, longitude: -111, radius_miles: 50 };

const candidate = (id: string, fields: Partial<Candidate> = {}): Candidate => ({
  id,
  rowid: 1,
  failed: 0,
  isHidden: false,
  isUnplaced: false,
  ...fields,
});
/** Records that come back when the filters at these bits go, one at a time. */
const miss = (id: string, bits: readonly number[], distanceMiles?: number): NearMiss => ({
  ...candidate(id, distanceMiles === undefined ? {} : { distanceMiles }),
  restoredBy: bits.reduce((all, bit) => all | (1 << bit), 0),
});

describe('describeZeroHit', () => {
  useDirectory();

  async function explain({
    near,
    query,
    ...context
  }: Partial<ZeroHitContext> &
    Pick<ZeroHitContext, 'misses' | 'names'> & {
      near?: PlaceFilters['near'];
      query?: string;
    }): Promise<string> {
    using directory = await getDirectory(new AbortController().signal);
    const filters: PlaceFilters = {
      applied: {},
      near,
      notices: [],
      search: query === undefined ? undefined : buildSearchQuery(query),
      sql: [],
    };
    return describeZeroHit({
      directory,
      filters,
      finder: FINDER,
      hiddenMatches: 0,
      noun: NOUN,
      rerun: () => [],
      ...context,
    }).join(' ');
  }

  it('names the filter that brings back the most, the first of them on a tie', async () => {
    const names = ['state', 'agency', 'activity'];
    const misses = [miss('a', [0]), miss('b', [1]), miss('c', [1]), miss('d', [2])];
    expect(await explain({ names, misses })).toBe(
      'No campground matched. Without agency, 2 match.',
    );
    expect(await explain({ names, misses: [miss('a', [1, 2])] })).toBe(
      'No campground matched. Without agency, 1 matches.',
    );
  });

  it('keeps filter advice when all matches are hidden', async () => {
    expect(await explain({ hiddenMatches: 2, names: ['state'], misses: [miss('a', [0])] })).toBe(
      'Without state, 1 matches.',
    );
  });

  it('says when no one filter helps, unless there is only one', async () => {
    expect(await explain({ names: ['state', 'agency'], misses: [] })).toBe(
      'No campground matched. Dropping any one filter still leaves none.',
    );
    expect(await explain({ names: ['state'], misses: [] })).toBe('No campground matched.');
    expect(await explain({ names: [], misses: [], scope: 'Two were searched.' })).toBe(
      'No campground matched. Two were searched.',
    );
  });

  it('gives the nearest record and a radius that reaches it, never dropping near', async () => {
    const text = await explain({
      near: NEAR,
      names: ['state', 'near'],
      misses: [
        miss(LOOK_ROCK, [1], 300.2),
        miss(PINEGROVE, [1], 60.01),
        miss('x', [0], 20),
        miss('unplaced', [1]),
      ],
    });
    // Three come back without near, but the radius says more.
    expect(text).toBe(
      'No campground matched. Without state, 1 matches; the nearest is x at 20 miles. With every filter kept, the nearest campground is "PINEGROVE" at 60 miles; near.radius_miles: 61 reaches it.',
    );
  });

  it('says when no radius helps', async () => {
    expect(await explain({ near: NEAR, names: ['near'], misses: [] })).toBe(
      'No campground matched. No wider radius finds one that passes the other filters.',
    );
    expect(await explain({ near: NEAR, names: ['state', 'agency', 'near'], misses: [] })).toBe(
      'No campground matched. Dropping any one filter but near still leaves none. No wider radius finds one that passes the other filters.',
    );
    expect(await explain({ near: NEAR, names: ['near'], misses: [miss(PINEGROVE, [0], 75)] })).toBe(
      'No campground matched. The nearest campground is "PINEGROVE" at 75 miles; near.radius_miles: 75 reaches it.',
    );
  });

  it.each<[what: string, latitude: number, longitude: number, intended: string | undefined]>([
    ['a longitude without its minus sign', 35.6, 83.94, 'latitude 35.6, longitude -83.94'],
    ['a swapped pair', -83.94, 35.6, 'latitude 35.6, longitude -83.94'],
    ['a latitude with a minus sign', -35.6, -83.94, 'latitude 35.6, longitude -83.94'],
    ['Guam', 13.45, 144.8, undefined],
    ['American Samoa', -14.3, -170.7, undefined],
    ['Paris', 48.86, 2.35, undefined],
  ])(
    'names the pair that was meant instead of a huge radius: %s',
    async (_what, latitude, longitude, intended) => {
      const near = { latitude, longitude, radius_miles: 50 };
      const text = await explain({ near, names: ['near'], misses: [miss(PINEGROVE, [0], 6512.4)] });
      expect(text).toBe(
        `No campground matched. The nearest campground is "PINEGROVE" at 6512.4 miles${
          intended
            ? `. near may have a wrong sign, or its latitude and longitude swapped: ${intended} is within the range of US coordinates.`
            : '; near.radius_miles: 6513 reaches it.'
        }`,
      );
    },
  );

  it('offers a filter that names records only when nothing else helps', async () => {
    const pinned = ['facility_ids'];
    const names = [...pinned, 'state'];
    const many = [miss('a', [0]), miss('b', [0])];
    expect(await explain({ names, pinned, misses: [...many, miss('c', [1])] })).toContain(
      'Without state, 1 matches.',
    );
    expect(await explain({ names, pinned, misses: many })).toContain(
      'Without facility_ids, 2 match.',
    );
    expect(await explain({ names: pinned, pinned, misses: many })).toBe('No campground matched.');
  });

  it('offers the query after the other filters, and before one that names records', async () => {
    const pinned = ['facility_ids'];
    const names = [...pinned, 'kinds', 'query'];
    const byIds = [miss('a', [0]), miss('b', [0]), miss('c', [0])];
    const byQuery = [miss('d', [2]), miss('e', [2])];
    expect(
      await explain({ names, pinned, misses: [...byIds, ...byQuery, miss('f', [1])] }),
    ).toContain('Without kinds, 1 matches.');
    expect(await explain({ names, pinned, misses: [...byIds, ...byQuery] })).toContain(
      'Without query, 2 match.',
    );
    expect(await explain({ names, pinned, misses: byIds })).toContain(
      'Without facility_ids, 3 match.',
    );
    // On its own, dropping it is no search at all.
    expect(await explain({ names: ['query'], misses: [miss('d', [0])] })).toBe(
      'No campground matched.',
    );
  });

  it('offers the parent before the individual IDs, even if more records have that parent', async () => {
    const pinned = ['facility_ids', 'entry_ids'];
    const names = ['entry_ids', 'facility_ids'];
    const entries = [miss('a', [0]), miss('b', [0])];
    expect(await explain({ names, pinned, misses: [...entries, miss('c', [1])] })).toContain(
      'Without facility_ids, 1 matches.',
    );
    expect(await explain({ names, pinned, misses: entries })).toContain(
      'Without entry_ids, 2 match.',
    );
  });

  it('says what each word matches alone, up to ten of them', async () => {
    expect(await explain({ names: ['query'], misses: [], query: 'pigr zebra' })).toBe(
      'No campground matched. Alone, "pigr" matches 1 campground and "zebra" matches 0. Word counts cover the whole directory, including unlisted campgrounds and all site usages, regardless of filters.',
    );
    const words = Array.from({ length: 12 }, (_, i) => `w${i}`).join(' ');
    const text = await explain({ names: ['query'], misses: [], query: words });
    expect(text).toContain('Alone, "w0" matches 0 campgrounds, "w1" matches 0,');
    expect(text).toContain('and "w9" matches 0 (the first 10 of 12 words).');
    expect(text).not.toContain('w10');
  });

  describe('with a word put right', () => {
    const hidden = candidate('a', { isHidden: true });
    const spelled =
      'Alone, "pinegrave" matches 0 campgrounds. Spelled "pinegrove", the query matches';

    /** @param kept What the call finds with its other filters. @param alone Without them. */
    const respelled = (kept: Candidate[], alone: Candidate[] = kept, names = ['state', 'query']) =>
      explain({
        names,
        misses: [],
        query: 'pinegrave',
        rerun: (_query, filters) => (filters === 'none' ? alone : kept),
      });

    it('counts what the same call shows, not what it leaves out', async () => {
      const some = [candidate('a'), candidate('b'), hidden, candidate('c', { isUnplaced: true })];
      expect(await respelled(some)).toContain(`${spelled} 2 campgrounds.`);
      expect(await respelled([candidate('a')], some)).toContain(`${spelled} 1 campground.`);
    });

    it('says when every record it shows fails the other filters', async () => {
      const two = [candidate('a'), candidate('b'), hidden];
      expect(await respelled([], two)).toContain(
        `${spelled} 2 campgrounds, but none that pass the other filters.`,
      );
      expect(await respelled([hidden], [candidate('b'), hidden])).toContain(
        `${spelled} 1 campground, but it doesn't pass the other filters.`,
      );
    });

    it('says when the call leaves out every record of that name whatever its filters', async () => {
      // The fixture has one campground called Pinegrove.
      for (const found of [[hidden], []]) {
        expect(await respelled(found, found, ['query'])).toContain(
          `${spelled} 1 campground that this search leaves out.`,
        );
      }
    });
  });
});

describe('describeHidden', () => {
  useDirectory(
    addCampgrounds([
      { id: 'nameless', name: '' },
      { id: 'blank', name: '' },
    ]),
  );
  const hidden = async (...ids: string[]) => {
    using directory: Directory = await getDirectory(new AbortController().signal);
    return describeHidden(
      directory,
      FINDER,
      ids.map((id) => candidate(id, { isHidden: true })),
      NOUN,
    ).join(' ');
  };

  it('names up to three, each name once, and leaves out those without one', async () => {
    expect(await hidden()).toBe('');
    expect(await hidden(PINEGROVE)).toMatch(/^1 unlisted campground matches: "PINEGROVE"\. It has/);
    expect(await hidden(PINEGROVE, LOOK_ROCK)).toMatch(
      /^2 unlisted campgrounds match: "PINEGROVE" and "Look Rock Campground"\. They have/,
    );
    expect(await hidden(PINEGROVE, PINEGROVE, 'nameless', LOOK_ROCK, UPPER_PINES)).toMatch(
      /^5 unlisted campgrounds match, including "PINEGROVE" and "Look Rock Campground"\. They have/,
    );
    expect(await hidden('nameless')).toMatch(
      /^1 unlisted campground matches, but RIDB gives no name for any\. It has/,
    );
    expect(await hidden('nameless', 'blank')).toMatch(
      /^2 unlisted campgrounds match, but RIDB gives no name for any\. They have/,
    );
  });
});

describe('the other sentences', () => {
  it('say how many an offset skipped', () => {
    expect(describePastEnd(5, 1, NOUN)).toBe('Offset 5 is past the end: 1 campground matches.');
    expect(describePastEnd(5000, 1204, NOUN)).toBe(
      'Offset 5000 is past the end: 1,204 campgrounds match.',
    );
  });

  it('count what near couldn’t place', () => {
    expect(describeUnplaced(0, NOUN)).toEqual([]);
    expect(describeUnplaced(1, NOUN)[0]).toMatch(/^1 campground that passes .* place it\.$/);
    expect(describeUnplaced(2, NOUN)[0]).toMatch(/^2 campgrounds that pass .* place them\.$/);
  });

  it('take a record that fails one filter as restored by that one', () => {
    expect(asNearMisses([candidate('a', { failed: 4 })])[0]?.restoredBy).toBe(4);
  });
});

/**
 * @fileoverview Tests for the counts, names, and distances notices print, and for
 * dropping what a record doesn't publish.
 * @module tests/services/query/phrasing.test
 */

import { describe, expect, it } from 'vitest';
import { joinNames, plural, roundMiles } from '@/services/query/phrasing.js';
import { present } from '@/services/query/present.js';

describe('plural', () => {
  it.each([
    [0, '0 match'],
    [1, '1 matches'],
    [2, '2 match'],
    [1204, '1,204 match'],
  ])('reads %i as "%s"', (count, text) => {
    expect(plural(count, 'matches', 'match')).toBe(text);
  });
});

describe('joinNames', () => {
  it('lists none, one, two, and more', () => {
    expect(joinNames([])).toBe('');
    expect(joinNames(['A'])).toBe('A');
    expect(joinNames(['A', 'B'])).toBe('A and B');
    expect(joinNames(['A', 'B', 'C'])).toBe('A, B, and C');
    expect(joinNames(['A', 'B', 'C'], 'or')).toBe('A, B, or C');
  });
});

describe('roundMiles', () => {
  it('keeps one decimal', () => {
    expect([0, 0.04, 0.05, 15.751, 919.96].map(roundMiles)).toEqual([0, 0, 0.1, 15.8, 920]);
  });
});

describe('present', () => {
  it('drops null and undefined, and nothing else that looks empty', () => {
    const fields = { a: null, b: undefined, zero: 0, no: false, blank: '', none: [] as string[] };
    expect(Object.entries(present(fields))).toEqual([
      ['zero', 0],
      ['no', false],
      ['blank', ''],
      ['none', []],
    ]);
  });
});

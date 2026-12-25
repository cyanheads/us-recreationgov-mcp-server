/**
 * @fileoverview Tests for the counts, names, and distances notices print, and for
 * dropping what a record doesn't publish.
 * @module tests/services/query/phrasing.test
 */

import { describe, expect, it } from 'vitest';
import {
  joinNames,
  plural,
  printedName,
  quoteName,
  roundMiles,
  withArticle,
} from '@/services/query/phrasing.js';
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

describe('withArticle', () => {
  it.each([
    ['a', ['trailer', '7 ft tent', '10 ft tent', '12 ft van', '30 ft trailer', '110 ft maximum']],
    ['an', ['8 ft tent', '8.5 ft tent', '11 ft tent', '18 ft van', '18.5 ft van', '80 ft trailer']],
  ])('puts "%s" before a number read that way', (article, texts) => {
    for (const text of texts) expect(withArticle(text)).toBe(`${article} ${text}`);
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

describe('quoteName', () => {
  it('sets a published name apart from the sentence around it', () => {
    expect(quoteName('PINEGROVE')).toBe('"PINEGROVE"');
    // Its own quotes can't close the ones around it.
    expect(quoteName('The "Narrows" Permit')).toBe(`"The 'Narrows' Permit"`);
    expect(quoteName('Two\r\n  lines')).toBe('"Two lines"');
  });

  it('cuts a name of over 80 characters', () => {
    expect(quoteName('a'.repeat(80))).toBe(`"${'a'.repeat(80)}"`);
    expect(quoteName('a'.repeat(81))).toBe(`"${'a'.repeat(79)}…"`);
    // Cut between characters, never inside one.
    expect(quoteName('🏕'.repeat(81))).toBe(`"${'🏕'.repeat(79)}…"`);
  });
});

describe('printedName', () => {
  it('is what stands between the quotation marks, and prints as itself', () => {
    const long = `The  "${'Long '.repeat(20)}" Loop`;
    for (const name of ['PINE', 'POINT  PARK', 'The "Upper"\tLoop', long, '🏕'.repeat(81)]) {
      const printed = printedName(name);
      expect(quoteName(name)).toBe(`"${printed}"`);
      expect(printedName(printed)).toBe(printed);
    }
    expect(printedName('The "Upper"\t Loop')).toBe("The 'Upper' Loop");
    expect(Array.from(printedName(long))).toHaveLength(80);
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

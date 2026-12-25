/**
 * @fileoverview Tests that reading a field costs in proportion to its length.
 * One field can hold megabytes and blocks its thread until it is read, so no
 * pattern may try a stretch of it once per character. Work is counted in the
 * steps of a backtracking matcher.
 * @module tests/services/directory/text-cost.test
 */

import { describe, expect, it } from 'vitest';
import { decodeEntities } from '@/services/directory/html-entities.js';
import {
  htmlToMarkdown,
  mergeDescriptions,
  searchText,
} from '@/services/directory/html-markdown.js';
import {
  cleanText,
  isPhrase,
  parseAddress,
  parseAmps,
  parseDate,
  parseEmail,
  parseLengthFt,
  parseMiles,
  parsePeople,
  parsePhone,
  parseVehicleAccess,
  unlessNone,
} from '@/services/directory/parse-values.js';
import { foldApostrophes, indexText, joinApostrophes } from '@/services/directory/schema.js';
import { classifySiteType } from '@/services/directory/site-types.js';
import { parseState } from '@/services/directory/state-locator.js';
import { countSteps, growthOf } from './regex-steps.js';

/** Everything that runs a pattern over a field's text. */
const READERS: Record<string, (text: string) => unknown> = {
  classifySiteType,
  cleanText,
  decodeEntities,
  foldApostrophes,
  htmlToMarkdown,
  indexText,
  isPhrase,
  joinApostrophes,
  mergeDescriptions: (text) => mergeDescriptions('A cave tour.', text),
  parseAddress: (text) => parseAddress(text),
  parseAmps,
  parseDate,
  parseEmail,
  parseLengthFt,
  parseMiles,
  parsePeople,
  parsePhone,
  parseState,
  parseVehicleAccess,
  searchText,
  unlessNone: (text) => unlessNone(text),
};

/** What a field can start with, repeat, and end with, chosen to nearly match some pattern. */
const STARTS = ['', 'a@b', '1', '30 ft', '<a href='];
const UNITS = [
  ...[' ', '.', '1', 'a', '!', '-', "'", '"', '<', '&', '#', '/', '\\', '\n', '*'],
  ...['1 ', '1.', '.a', 'a.', ', ', '30 amps ', "a's", "a'b", "a'b ", 'http://'],
  ...['<p ', '<p "', ' href=', '</style ', '&#1', '&amp', '](', '](<'],
];
const ENDS = ['', ' x', '>'];

const SHAPES = STARTS.flatMap((start) =>
  UNITS.flatMap((unit) => ENDS.map((end) => ({ start, unit, end }))),
);

describe('the cost of a field twice as long', () => {
  it.each(Object.entries(READERS))('is about twice as high for %s', async (_name, read) => {
    const costly: string[] = [];
    for (const { start, unit, end } of SHAPES) {
      const growth = await growthOf((length) => read(start + unit.repeat(length) + end), 30);
      if (growth > 2.5) costly.push(`${growth.toFixed(1)} times for ${JSON.stringify(unit)}`);
    }
    expect([...new Set(costly)]).toEqual([]);
  });
});

describe('countSteps', () => {
  it('tells apart what grows with the length, its square, and its cube', async () => {
    const growth = (pattern: RegExp) =>
      growthOf((length) => pattern.test(`<${' '.repeat(length)}x`), 50);
    expect(await growth(/<\s*>/)).toBeCloseTo(2, 0);
    expect(await growth(/\s+>/)).toBeCloseTo(4, 0);
    expect(await growth(/<\s*\s*\s*>/)).toBeCloseTo(7.6, 0);
  });

  it('leaves the results and the runtime’s own matcher as they were', async () => {
    const { exec } = RegExp.prototype;
    await countSteps(() => expect('a1b22'.replace(/\d+/g, '-')).toBe('a-b-'));
    await expect(countSteps(() => Promise.reject(new Error('stop')))).rejects.toThrow('stop');
    expect(RegExp.prototype.exec).toBe(exec);
  });
});

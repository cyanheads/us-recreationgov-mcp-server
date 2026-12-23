/**
 * @fileoverview Tests for turning caller text into an FTS5 query: what each term
 * becomes, by the design's search rules, and that the result runs on a real index.
 * @module tests/services/query/fts-query.test
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSearchQuery } from '@/services/query/fts-query.js';
import { type LoadedFixture, loadFixture } from '../../fixtures/export-fixture.js';
import { growthOf } from '../directory/regex-steps.js';

const matchOf = (text: string) => buildSearchQuery(text)?.match;
const NUL = String.fromCodePoint(0);

describe('buildSearchQuery', () => {
  it.each([
    ['one word', 'Yosemite', '"Yosemite"'],
    ['every word, all required', 'Upper  Pines\tcamp', '"Upper" AND "Pines" AND "camp"'],
    [
      'an apostrophe inside a term, apart or as one word',
      "Coeur d'Alene",
      `"Coeur" AND ("d'Alene" OR "dAlene")`,
    ],
    [
      'every mark for one alike',
      'Pu\u{2BB}u O\u{B4}Brien`',
      `("Pu'u" OR "Puu") AND ("O'Brien'" OR "OBrien'")`,
    ],
    ['an apostrophe that parts no letters', "'Ohi 4'6 rock'", `"'Ohi" AND "4'6" AND "rock'"`],
    ['a lone mark, dropped', '\u{2BB} pines', '"pines"'],
    [
      'a possessive typed as two words, or an s that is a word of its own',
      'Devil s Garden',
      '("Devils" OR ("Devil" AND "s")) AND "Garden"',
    ],
    ['an s that follows no word', 's fork', '"s" AND "fork"'],
    ['an s after a small word', 'the s fork', '"s" AND "fork"'],
    ['a possessive without its apostrophe', "Devil's Garden", '"Devils" AND "Garden"'],
    ['a curly possessive', 'Devil\u{2019}s Garden', '"Devils" AND "Garden"'],
    ['a quotation mark, doubled', 'say"hi', '"say""hi"'],
    [
      'FTS5 operators as words',
      'pine* OR b:c NEAR(x) -y',
      '"pine*" AND "OR" AND "b:c" AND "NEAR(x)" AND "-y"',
    ],
    ['terms without a letter or digit, dropped', '"*" pines - ()', '"pines"'],
    ['letters and digits of any script', '日本 ٣', '"日本" AND "٣"'],
    ['a repeated word once', 'creek Creek CREEK', '"CREEK"'],
    [
      'a word repeated in other spellings once',
      "Hawai'i Hawaii Hawai\u{2BB}i",
      `("Hawai'i" OR "Hawaii")`,
    ],
    ['a word repeated with other accents once', 'Caf\u{E9} cafe\u{301} cafe', '"cafe"'],
    ['a control character as a space', `half${NUL}dome`, '"half" AND "dome"'],
  ])('reads %s', (_what, text, match) => {
    expect(matchOf(text)).toBe(match);
  });

  it('drops small words only while another term remains', () => {
    expect(matchOf('permits for Half Dome')).toBe('"permits" AND "Half" AND "Dome"');
    expect(matchOf('A An AND at for in of on the to lake')).toBe('"lake"');
    expect(matchOf('the of')).toBe('"the" AND "of"');
  });

  it.each([
    ['mt', 'mount'],
    ['st', 'saint'],
    ['ft', 'fort'],
    ['nf', 'national forest'],
    ['np', 'national park'],
    ['nwr', 'national wildlife refuge'],
    ['cg', 'campground'],
  ])('looks for %s and %s alike', (short, long) => {
    const group = `("${short}" OR "${long}")`;
    expect(matchOf(short)).toBe(group);
    // Written as people write it: in capitals, with a period.
    expect(matchOf(`${short.toUpperCase()}.`)).toBe(group);
    if (!long.includes(' ')) expect(matchOf(long)).toBe(group);
  });

  it('keeps each term as the caller wrote it, for the notice', () => {
    expect(buildSearchQuery('Mt. Whitney')).toEqual({
      match: '("mt" OR "mount") AND "Whitney"',
      terms: [
        { text: 'Mt.', match: '("mt" OR "mount")', isGeneric: false },
        { text: 'Whitney', match: '"Whitney"', isGeneric: false },
      ],
    });
  });

  it.each(['', '   ', '"*( ^ -', NUL, '&&'])('has no query for %j', (text) => {
    expect(buildSearchQuery(text)).toBeUndefined();
  });
});

describe('the cost of a query twice as long', () => {
  it.each(["'", "a'", "a'b ", "a's", 's ', 'a s ', 's)', ' ', 'e\u{301}', "\u{2BB}a'"])(
    'is about twice as high for %j over and over',
    async (unit) => {
      expect(await growthOf((length) => buildSearchQuery(unit.repeat(length)))).toBeLessThan(2.5);
    },
  );
});

describe('on the fixture index', () => {
  let fixture: LoadedFixture;
  beforeAll(async () => {
    fixture = await loadFixture();
  });
  afterAll(() => fixture.db.close());

  const search = (text: string) =>
    fixture.db
      .prepare(
        `SELECT facility.id AS id FROM facility_fts JOIN facility ON facility.rowid = facility_fts.rowid
         WHERE facility_fts MATCH ? ORDER BY id`,
      )
      .all(matchOf(text) as string)
      .map((row) => (row as { id: string }).id);

  it('finds a name by either spelling, singular or plural', () => {
    expect(search('Mount Whitney')).toContain('233260');
    expect(search('mt whitney')).toEqual(search('Mount Whitney'));
    expect(search('pinegrove coconino NF')).toEqual(['232147']);
    expect(search('Enchantments')).toEqual(expect.arrayContaining(['233273', '445863']));
  });

  it('runs whatever a caller types', () => {
    const hostile = [
      '"',
      'a"b"',
      'NOT',
      'x AND',
      'NEAR/2',
      '{name}:x',
      '^start',
      'x*',
      '\\',
      ';--',
    ];
    for (const text of hostile) {
      if (matchOf(text) !== undefined) expect(() => search(text)).not.toThrow();
    }
    expect(hostile.filter((text) => matchOf(text) !== undefined)).toHaveLength(7);
  });
});

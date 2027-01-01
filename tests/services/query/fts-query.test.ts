/**
 * @fileoverview Tests for turning caller text into an FTS5 query: what each term
 * becomes, by the design's search rules, and that the result runs on a real index.
 * @module tests/services/query/fts-query.test
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STATES } from '@/services/directory/state-locator.js';
import { buildSearchQuery, shortenedQueries } from '@/services/query/fts-query.js';
import { type LoadedFixture, loadFixture } from '../../fixtures/export-fixture.js';
import { growthOf } from '../directory/regex-steps.js';

const matchOf = (text: string) => buildSearchQuery(text)?.match;
const withState = (literal: string, code: string) =>
  `(${literal} OR state:"\u{E000}state${code}0")`;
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
      withState(`("Hawai'i" OR "Hawaii")`, 'HI'),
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
    expect(matchOf(`${short.toUpperCase()}.`)).toBe(
      short === 'mt' ? withState(group, 'MT') : group,
    );
    if (long.includes(' ')) expect([...shortenedQueries(long)]).toContain(short.toUpperCase());
    if (!long.includes(' ')) expect(matchOf(long)).toBe(group);
  });

  it.each<[short: string, ...long: string[]]>([
    ['nra', 'national recreation area'],
    ['nrra', 'national river and recreation area', 'national river recreation area'],
    ['nm', 'national monument'],
    ['ns', 'national seashore'],
    ['nl', 'national lakeshore'],
    ['nmp', 'national military park'],
    ['nb', 'national battlefield'],
    ['nbp', 'national battlefield park'],
    ['nmem', 'national memorial'],
    ['npres', 'national preserve'],
    ['npp', 'national park and preserve', 'national park preserve'],
    ['nhp', 'national historic park'],
    ['nhs', 'national historic site'],
    ['nht', 'national historic trail'],
    ['nst', 'national scenic trail'],
    ['nrt', 'national recreation trail'],
    ['nca', 'national conservation area'],
    ['nha', 'national heritage area'],
    ['nsa', 'national scenic area'],
    ['ng', 'national grassland'],
    ['nr', 'national river'],
    ['nsr', 'national scenic river', 'national scenic riverway'],
    ['wsr', 'wild and scenic river', 'wild scenic river'],
    ['wsa', 'wilderness study area'],
    ['wma', 'wildlife management area'],
    ['nms', 'national marine sanctuary'],
    ['nerr', 'national estuarine research reserve'],
    ['nvm', 'national volcanic monument'],
    ['nfh', 'national fish hatchery'],
    ['srma', 'special recreation management area'],
    ['acec', 'area of critical environmental concern'],
    ['natl', 'national'],
    ['mtn', 'mountain'],
    ['mtns', 'mountain'],
    ['pt', 'point'],
    ['rec', 'recreation'],
    ['th', 'trailhead'],
    ['tr', 'trail'],
  ])('looks for %s written out as %s too', (short, ...long) => {
    const forms = [short, ...long].map((form) => `"${form}"`).join(' OR ');
    expect(matchOf(short)).toBe(`(${forms})`);
    const asCode = (literal: string) => (short === 'nm' ? withState(literal, 'NM') : literal);
    expect(matchOf(`${short.toUpperCase()}.`)).toBe(asCode(`(${forms})`));
    // With a mark after every letter it may be published that way as well.
    const dotted = `${[...short.toUpperCase()].join('.')}.`;
    expect(matchOf(dotted)).toBe(asCode(`(${forms} OR "${dotted}")`));
    for (const name of long) expect([...shortenedQueries(name)]).toContain(short.toUpperCase());
  });

  it('reads a short form with an apostrophe, and one beside a hyphen or a slash', () => {
    const national = `("natl" OR "national" OR ("Nat'l" OR "Natl"))`;
    expect(matchOf("Nat'l")).toBe(national);
    expect(matchOf('Nat\u{2019}l')).toBe(national);
    expect(matchOf('Mtns-Desert')).toBe('("mtns Desert" OR "mountain Desert" OR "Mtns-Desert")');
    expect(matchOf('(Wildlife/Rec.)')).toContain('Wildlife recreation');
    // Two in one term are written out together.
    expect(matchOf('Mtn/NRA')).toContain('"mountain national recreation area"');
    // An initial typed apart may be the end of one: `N S` is `NS`, or an N and an S.
    expect(matchOf('Tammar N S')).toBe(
      '"Tammar" AND ("ns" OR "national seashore" OR ("NS" OR ("N" AND "S")))',
    );
  });

  it('leaves a word typed in full, and one that only looks shortened, as typed', () => {
    for (const word of ['national', 'mountain', 'mountains', 'point', 'recreation', 'rv']) {
      expect(matchOf(word)).toBe(`"${word}"`);
    }
    expect(matchOf('rec.gov pt5 mtnside NM-15a')).toBe(
      '"rec.gov" AND "pt5" AND "mtnside" AND ("nm 15a" OR "national monument 15a" OR "NM-15a")',
    );
  });

  it.each<[text: string, together: string | undefined]>([
    ['West Point Lake', '"West Point Lake"'],
    ['Rocky Mountain National Park campground', '"Rocky Mountain National Park"'],
    // An abbreviation that RIDB swaps with its word has no one phrase.
    ['Mt. Whitney', undefined],
    ['Mt. Whitney Natl Forest', undefined],
    ['NRA', undefined],
    [
      'the Lake Mead NRA campground',
      '("Lake Mead NRA" OR "Lake Mead nra" OR "Lake Mead national recreation area")',
    ],
    [
      'Lake Mead Natl Rec Area',
      '("Lake Mead Natl Rec Area" OR "Lake Mead natl rec Area" OR "Lake Mead national recreation Area")',
    ],
    [
      'Rio Mtn WSR',
      '("Rio Mtn WSR" OR "Rio mtn wsr" OR "Rio mountain wild and scenic river" OR "Rio mountain wild scenic river")',
    ],
  ])('looks for the words of %s side by side', (text, together) => {
    expect(buildSearchQuery(text)?.together).toBe(together);
  });

  it('keeps each term as the caller wrote it, for the notice', () => {
    expect(buildSearchQuery('Mt. Whitney')).toEqual({
      text: 'Mt. Whitney',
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

describe('a state in the query', () => {
  const states = (query: string) =>
    buildSearchQuery(query)?.terms.flatMap((term) => term.state?.code ?? []);
  it.each(STATES)('reads $name anywhere and $code at the end', ({ name, code }) => {
    expect(states(`${name} park`)).toEqual([code]);
    expect(states(code)).toEqual([code]);
    expect(states(`park (${code}) campground`)).toEqual(code === 'IN' ? [] : [code]);
    expect(states(`${code} park`)).toEqual([]);
  });
  it.each([
    ['Washington, D.C.', 'DC'],
    ['Hawaiʻi', 'HI'],
    ['United States Virgin Islands', 'VI'],
    ['Virgin Islands', 'VI'],
  ])('recognizes %s as one name', (name, code) => {
    expect(states(name)).toEqual([code]);
  });
  it.each(['Mt Hood', 'camping near me', 'permit id', 'is it ok', 'Mt. Whitney IN'])(
    'keeps %s literal',
    (text) => {
      expect(states(text)).toEqual([]);
    },
  );
});

describe('shortenedQueries', () => {
  it.each([
    ['Mountains-Desert Peaks', 'MTNS-Desert Peaks'],
    ['Little Point/Big Point', 'Little PT/Big PT'],
    ['Roan National Park & Preserve', 'Roan NPP'],
    ['Tall National Recreational Trail', 'Tall NRT'],
    ['Dove National Historical Park', 'Dove NHP'],
    ['Great National Forests', 'Great NF'],
    ['Cedar National Recreation Area', 'Cedar NATL REC Area'],
    ['West Wild and Scenic River', 'West WSR'],
    ['West Wild & Scenic River', 'West WSR'],
    ['East Mountain National Park', 'East MTN NP'],
    ['East Mountains National Park', 'East MTNS NP'],
  ])('tries %s as %s', (text, short) => {
    expect([...shortenedQueries(text)]).toContain(short);
  });

  it('leaves unrelated words and punctuation alone', () => {
    expect([...shortenedQueries('international checkpoints mountainside !!!')]).toEqual([]);
  });

  it.each(['9', 'National National ', '  \r\n', '§1 x', 'Mountain National Recreation Area '])(
    'scans a repeated %j in linear work',
    async (unit) => {
      const scan = (n: number) => [...shortenedQueries(`${unit.repeat(n)}\ny`)];
      expect(await growthOf(scan)).toBeLessThan(2.5);
    },
  );
});

describe('the cost of a query twice as long', () => {
  it.each([
    ...["'", "a'", "a'b ", "a's", 's ', 'a s ', 's)', ' ', 'e\u{301}', "\u{2BB}a'"],
    ...['-', '.', '\n', 'nm ', 'nm\n', 'nm-', 'n.', '(nm', '-nm ', 'rec/a '],
    ...['West Virginia ', 'accessible-', 'TH ', '  \r\n', '§1 x'],
  ])('is about twice as high for %j over and over', async (unit) => {
    expect(await growthOf((length) => buildSearchQuery(unit.repeat(length)))).toBeLessThan(2.5);
  });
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

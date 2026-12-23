/**
 * @fileoverview Tests for full-text search over a loaded directory, through
 * ranked queries with the design's column weights, and for the text a field is
 * indexed as. How the index is stored is not asserted.
 * @module tests/services/directory/search.test
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { indexText, rankSql } from '@/services/directory/schema.js';
import { type LoadedFixture, loadFixture } from '../../fixtures/export-fixture.js';

const TABLE = { area: 'area', entry: 'permit_entry', facility: 'facility', tour: 'tour' } as const;

let loaded: LoadedFixture;
beforeAll(async () => {
  loaded = await loadFixture();
});
afterAll(() => loaded.db.close());

/** Names of the matches, best first. */
function search(kind: keyof typeof TABLE, match: string): string[] {
  const index = `${kind}_fts` as const;
  return loaded.db
    .prepare<{ name: string }>(
      `SELECT record.name FROM ${index} JOIN ${TABLE[kind]} AS record ON record.rowid = ${index}.rowid
       WHERE ${index} MATCH ? ORDER BY ${rankSql(index)}, record.id`,
    )
    .all(match)
    .map(({ name }) => name);
}

describe('indexText', () => {
  it.each([
    [
      'nothing to add',
      'Upper Pines, 6\u{2019}4\u{201D} \u{2018}tall\u{2019}',
      "Upper Pines, 6'4\u{201D} 'tall'",
    ],
    ['a possessive', 'Devil\u{2019}s Garden', 'Devils Garden'],
    ['a joined form at the end', "Coeur d'Alene Lake", "Coeur d'Alene Lake dAlene"],
    [
      'each joined form once',
      "O'Hara, O\u{2BC}Hara and Kaua\u{2BB}i",
      "O'Hara, O'Hara and Kaua'i OHara Kauai",
    ],
    ['every mark of a word', "Tempi'po'op Trail", "Tempi'po'op Trail Tempipoop"],
    ['the rest of a hyphenated word', "Ma-le'l Dunes", "Ma-le'l Dunes Ma-lel"],
    ['only the keyword that has it', "Fishing,d'Alene,Boating", "Fishing,d'Alene,Boating dAlene"],
    ['a mark that ends a word', 'S\u{ED}t\u{2BC} Y\u{E1}', "S\u{ED}t' Y\u{E1}"],
  ])('keeps the words as published: %s', (_what, text, indexed) => {
    expect(indexText(text)).toBe(indexed);
  });
});

describe('search', () => {
  it('matches other forms of a word', () => {
    expect(search('facility', '"enchantments" AND "lottery"').sort()).toEqual([
      'Enchantment Permit Area Advanced Lottery',
      'Enchantment Permit Area Daily Lottery',
    ]);
  });

  it('ranks a name above a description', () => {
    const matches = search('facility', '"mammoth"');
    expect(matches[0]).toBe('MAMMOTH CAVE NATIONAL PARK TOURS');
    expect(matches.length).toBeGreaterThan(1);
  });

  it('finds a tour by its name and by its desk’s name', () => {
    expect(search('tour', '"frozen niagara"').sort()).toEqual([
      'Focus on Frozen Niagara Tour',
      'Frozen Niagara',
    ]);
    expect(search('tour', '"mammoth cave national park"')).toHaveLength(20);
  });

  it('finds a facility by its area, city, and keyword', () => {
    expect(search('facility', '"smoky"')).toContain('Look Rock Campground');
    expect(search('facility', '"walland"')).toContain('Look Rock Campground');
    expect(search('facility', '"PIGR"')).toEqual(['PINEGROVE']);
  });

  it('finds entries by town and permit, and areas by name', () => {
    expect(search('entry', '"grand marais"').sort()).toEqual([
      'Duncan Lake (op)',
      'Partridge Lake Trail (oh)',
    ]);
    expect(search('entry', '"enchantment" AND "colchuck"')[0]).toBe('Colchuck Zone');
    expect(search('area', '"yosemite"')).toEqual(['Yosemite National Park']);
  });

  it('ignores accents and reads punctuation as the index does', () => {
    expect(search('facility', '"mt." AND "whítney"')).toContain('(OLD) Mt. Whitney (OLD)');
  });

  it('matches the words of a description but not its link targets', () => {
    expect(search('facility', '"needles" AND "remote"')).toEqual([
      'Canyonlands National Park Needles District GROUP Campsites',
    ]);
    expect(search('facility', '"https"')).toEqual([]);
    expect(search('area', '"usbr"')).toEqual([]);
  });
});

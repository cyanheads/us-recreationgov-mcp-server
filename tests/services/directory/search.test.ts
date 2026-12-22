/**
 * @fileoverview Tests for full-text search over a loaded directory, through
 * ranked queries with the design's column weights. How the index is stored is
 * not asserted.
 * @module tests/services/directory/search.test
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rankSql } from '@/services/directory/schema.js';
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

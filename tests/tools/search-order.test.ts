/**
 * @fileoverview Tests for the order of a text search. Someone who names a place
 * gets that place first, however long its description is and however often a
 * record's other text repeats the words.
 * @module tests/tools/search-order.test
 */

import { describe, expect, it } from 'vitest';
import { findAreasTool } from '@/mcp-server/tools/definitions/find-areas.tool.js';
import { findCampgroundsTool } from '@/mcp-server/tools/definitions/find-campgrounds.tool.js';
import { appendRows, call, useDirectory } from './harness.js';

/** Long enough to sink a record under one whose text is short, by word frequency alone. */
const LONG_TEXT = `<p>${'Granite walls rise over the river where deer graze at dusk. '.repeat(60)} Quartz.</p>`;

const campground = (FacilityID: string, FacilityName: string, fields: Record<string, string>) => ({
  FacilityID,
  FacilityName,
  FacilityTypeDescription: 'Campground',
  Reservable: 'true',
  Enabled: 'true',
  ...fields,
});
const area = (RecAreaID: string, RecAreaName: string, fields: Record<string, string>) => ({
  RecAreaID,
  RecAreaName,
  Enabled: 'true',
  ...fields,
});
const REPEATED = 'zebra larch zebra larch zebra larch';

useDirectory({
  Facilities: appendRows([
    campground('keywords', 'Elk Bend', { Keywords: REPEATED, FacilityDescription: REPEATED }),
    campground('one-word', 'Lone Larch', { Keywords: REPEATED }),
    campground('longer', 'Zebra Larch Horse and Group Camp', { Keywords: 'quartz' }),
    campground('apart', 'Larch at Zebra', { FacilityDescription: LONG_TEXT }),
    campground('exact', 'Zebra Larch', { FacilityDescription: LONG_TEXT }),
    campground('cove', 'QUOKKA COVE CAMPGROUND', {
      ParentRecAreaID: 'wombat',
      FacilityDescription: LONG_TEXT,
    }),
    campground('cove-group', 'QUOKKA COVE GROUP', { ParentRecAreaID: 'wombat' }),
    campground('cove-shelter', 'Quokka Cove Picnic Shelter', { ParentRecAreaID: 'wombat' }),
    campground('wombat-point', 'Wombat Point', { Keywords: 'wombat point lake' }),
    campground('devils', 'DEVILS QUOLL CAMPGROUND', {}),
    campground('devil-s', "Devil's Quoll Camp", {}),
    campground('tiger', 'Tiger Bend', { ParentRecAreaID: 'thylacine' }),
  ]),
  RecAreas: appendRows([
    area('keywords', 'Elk Bend', { Keywords: REPEATED, RecAreaDescription: REPEATED }),
    area('exact', 'Zebra Larch', { RecAreaDescription: LONG_TEXT }),
    area('wombat', 'Wombat Point Lake', {}),
    area('thylacine', 'Thylacine National Forest', {}),
  ]),
});

describe('a text search', () => {
  const campgrounds = async (query: string) =>
    (await call(findCampgroundsTool, { query })).data.campgrounds.map((row) => row.facility_id);

  it('puts names with more of the words first, and of those the ones with the fewest others', async () => {
    expect(await campgrounds('zebra larch')).toEqual([
      'exact',
      'apart',
      'longer',
      'one-word',
      'keywords',
    ]);
  });

  it('puts a campground before its group camp and its shelter', async () => {
    expect(await campgrounds('quokka cove')).toEqual(['cove', 'cove-group', 'cove-shelter']);
    // The area's name tells no more than the campground's own here.
    expect((await campgrounds('quokka cove wombat'))[0]).toBe('cove');
    expect((await campgrounds('quokka cove campground'))[0]).toBe('cove');
  });

  it('puts the campgrounds of an area before others that share its words', async () => {
    const found = await campgrounds('wombat point lake');
    expect(found.slice(0, 3).sort()).toEqual(['cove', 'cove-group', 'cove-shelter']);
    expect(found.slice(3)).toEqual(['wombat-point']);
  });

  it('finds a possessive with or without its apostrophe, whichever way it is published', async () => {
    for (const query of ["devil's quoll", 'devils quoll', 'devil\u{2019}s quoll']) {
      expect((await campgrounds(query)).sort()).toEqual(['devil-s', 'devils']);
    }
  });

  it('suggests a spelling that matches when a word matches nothing', async () => {
    const noticeOf = async (query: string) =>
      (await call(findCampgroundsTool, { query })).data.notice ?? '';
    const spelled = (text: string, count: string) =>
      `Spelled "${text}", the query matches ${count}.`;
    // A swap, a wrong letter, a missing one, and two words run together.
    expect(await noticeOf('zebar larch')).toContain(spelled('zebra larch', '5 campgrounds'));
    expect(await noticeOf('quokko cove')).toContain(spelled('quokka cove', '3 campgrounds'));
    expect(await noticeOf('devils quol')).toContain(spelled('devils quoll', '2 campgrounds'));
    expect(await noticeOf('quokkacove')).toContain(spelled('quokka cove', '3 campgrounds'));
    // An area's name counts too, and two changes are allowed in a long word.
    expect(await noticeOf('thylacinne')).toContain(spelled('thylacine', '1 campground'));
    // Nothing near it; a near word that then matches nothing with the rest; a short word.
    expect(await noticeOf('xylophone')).not.toContain('Spelled');
    expect(await noticeOf('thylacinne quokka')).not.toContain('Spelled');
    expect(await noticeOf('qxz')).not.toContain('Spelled');
    // Every word is in use, only never together.
    expect(await noticeOf('zebra quokka')).not.toContain('Spelled');
  });

  it('ranks by the text where no name has a word, not by the length of the name', async () => {
    const found = await campgrounds('quartz');
    expect(found[0]).toBe('longer'); // a keyword counts for more than the description
    expect(found.slice(1).sort()).toEqual(['apart', 'cove', 'exact']);
  });

  it('does so in every finder', async () => {
    const { data } = await call(findAreasTool, { query: 'zebra larch', area_ids: [] });
    expect(data.areas.map((row) => row.area_id)).toEqual(['exact', 'keywords']);
  });

  it('takes more words than SQLite joins tables', async () => {
    // 100 words in 199 characters; a join holds 64 tables.
    const words = Array.from({ length: 100 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join(' ');
    expect(words.length).toBeLessThanOrEqual(200);
    expect(await campgrounds(words)).toEqual([]);
  });
});

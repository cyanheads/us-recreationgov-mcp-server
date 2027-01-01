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
const OTHER_TEXT = LONG_TEXT.replace('Quartz', 'Basalt');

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
    campground('literal', 'Utah Tammar Lake', { FacilityDescription: OTHER_TEXT }),
    campground('geographic', 'Tammar Lake', {
      FacilityLatitude: '39.5',
      FacilityLongitude: '-111.5',
    }),
    campground('path', 'West Tammar Trail', { FacilityDescription: OTHER_TEXT }),
    campground('other-path', 'Tammar West TR', {}),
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
    campground('bare', 'Koala Rim', {}),
    campground('says-so', 'KOALA RIM CAMPGROUND', { FacilityDescription: LONG_TEXT }),
    campground('split', 'Potoroo Bluff Area (Numbat Lake)', {}),
    campground('together', 'Potoroo Lake Campground - Bilby Hills NF (UT)', {}),
    campground('and', 'Bandicoot and Dunnart River', {}),
    campground('ampersand', 'Bandicoot & Dunnart River', {}),
    campground('of-the', 'Rim of the Wallaroo Horse and Group Camp', {}),
    campground('without-of', 'Wallaroo Rim', {}),
    campground('mt', 'Mt. Bettong Horse and Group Camp', {}),
    campground('mount', 'Mount Bettong', {}),
    campground('mtn-together', 'Dibbler Mtn Camp Loop', { FacilityDescription: OTHER_TEXT }),
    campground('mtn-apart', 'Dibbler Camp Mtn', {}),
    campground('mountain', 'Dibbler Mountain Camp and Lodge Site', {}),
    campground('new-mexico', 'Dunnart Canyon (NM)', { FacilityDescription: OTHER_TEXT }),
    campground('monument', 'Canyon Loop, Dunnart National Monument', {}),
  ]),
  RecAreas: appendRows([
    area('keywords', 'Elk Bend', { Keywords: REPEATED, RecAreaDescription: REPEATED }),
    area('exact', 'Zebra Larch', { RecAreaDescription: LONG_TEXT }),
    area('wombat', 'Wombat Point Lake', {}),
    area('thylacine', 'Thylacine National Forest', {}),
    area('quoll-canyon', 'Quoll Canyon Wild and Scenic River', {}),
    area('quoll-river', 'Quoll River Wild and Scenic River', { RecAreaDescription: LONG_TEXT }),
    area('nra', 'Numbat Peak National Recreation Area', { RecAreaDescription: LONG_TEXT }),
    area('nra-office', 'Numbat Peak NRA Headquarters and Office', {}),
    area('nra-apart', 'Peak of Numbat NRA', {}),
  ]),
});

describe('a text search', () => {
  const campgrounds = async (query: string) =>
    (await call(findCampgroundsTool, { query })).data.campgrounds.map((row) => row.facility_id);

  it('puts names with more of the words first, then those that hold them side by side, then the shortest', async () => {
    expect(await campgrounds('zebra larch')).toEqual([
      'exact',
      'longer',
      'apart',
      'one-word',
      'keywords',
    ]);
    expect(await campgrounds('larch zebra')).toEqual([
      'exact',
      'apart',
      'longer',
      'one-word',
      'keywords',
    ]);
  });

  it('puts the place typed before a shorter name that has its words apart', async () => {
    for (const query of ['potoroo lake campground', 'potoroo lake']) {
      expect(await campgrounds(query)).toEqual(['together', 'split']);
    }
  });

  it('looks for the words between them too, such as and or of the', async () => {
    expect(await campgrounds('bandicoot and dunnart river')).toEqual(['and', 'ampersand']);
    expect(await campgrounds('bandicoot & dunnart river')).toEqual(['ampersand', 'and']);
    // Around them, such words and campground are not part of the name.
    for (const query of [
      'rim of the wallaroo',
      'the campground at Rim of the Wallaroo campground',
    ]) {
      expect(await campgrounds(query)).toEqual(['of-the', 'without-of']);
    }
    expect(await campgrounds('the wallaroo rim campground')).toEqual(['without-of', 'of-the']);
  });

  it('takes an abbreviation and its word as equal when it looks for words side by side', async () => {
    for (const query of ['mt bettong', 'mount bettong']) {
      expect(await campgrounds(query)).toEqual(['mount', 'mt']);
    }
  });

  it('keeps the words of a short form side by side, as typed or written out', async () => {
    const areas = async (query: string) =>
      (await call(findAreasTool, { query, area_ids: [] })).data.areas.map((row) => row.area_id);
    // Both names hold a river, a WSR, and as many words; one has them as typed.
    expect(await areas('quoll river WSR')).toEqual(['quoll-river', 'quoll-canyon']);
    for (const query of ['numbat peak NRA', 'numbat peak N.R.A.']) {
      expect(await areas(query), query).toEqual(['nra', 'nra-office', 'nra-apart']);
    }
    // The shortest name of the three has the words apart.
    expect(await campgrounds('dibbler mtn camp')).toEqual([
      'mtn-together',
      'mountain',
      'mtn-apart',
    ]);
  });

  it('puts the name that holds a short form as typed first, whatever else it can mean', async () => {
    expect(await campgrounds('dunnart canyon NM')).toEqual(['new-mexico', 'monument']);
  });

  it('ranks a literal state name first and explains geographic matches only when added', async () => {
    const query = 'Utah Tammar Lake';
    expect(await campgrounds(query)).toEqual(['literal', 'geographic']);
    expect((await call(findCampgroundsTool, { query })).data.notice).toContain('by location');
    const literal = await call(findCampgroundsTool, { query: 'Utah Tammar Lake basalt' });
    expect(literal.data.total).toBe(1);
    expect(literal.data.notice ?? '').not.toContain('by location');
    expect(await campgrounds('West Tammar TR')).toEqual(['path', 'other-path']);
    expect(await campgrounds('West Tammar Trail')).toEqual(['path']);
  });

  it('puts a campground before its group camp and its shelter', async () => {
    expect(await campgrounds('quokka cove')).toEqual(['cove', 'cove-group', 'cove-shelter']);
    // The area's name tells no more than the campground's own here.
    expect((await campgrounds('quokka cove wombat'))[0]).toBe('cove');
    expect((await campgrounds('quokka cove campground'))[0]).toBe('cove');
  });

  it('puts a name that says campground before the same one without, when the query says it', async () => {
    expect(await campgrounds('koala rim campground')).toEqual(['says-so', 'bare']);
    expect((await campgrounds('koala rim'))[0]).toBe('bare');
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
    for (const query of ['quartz', 'quartz campground']) {
      const found = await campgrounds(query);
      expect(found[0]).toBe('longer'); // a keyword counts for more than the description
      expect(found.slice(1).sort()).toEqual(['apart', 'cove', 'exact', 'says-so']);
    }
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

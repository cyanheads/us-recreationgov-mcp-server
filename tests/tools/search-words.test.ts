/**
 * @fileoverview Tests for what the words of a query find, through the finders:
 * the word for a record's kind, a name with an apostrophe in any spelling, and
 * the notice that offers another spelling when no match has the name asked for.
 * @module tests/tools/search-words.test
 */

import { describe, expect, it } from 'vitest';
import { findAreasTool } from '@/mcp-server/tools/definitions/find-areas.tool.js';
import { findCampgroundsTool } from '@/mcp-server/tools/definitions/find-campgrounds.tool.js';
import { findFacilitiesTool } from '@/mcp-server/tools/definitions/find-facilities.tool.js';
import { findPermitEntriesTool } from '@/mcp-server/tools/definitions/find-permit-entries.tool.js';
import { findToursTool } from '@/mcp-server/tools/definitions/find-tours.tool.js';
import { appendRows, call, plain, useDirectory } from './harness.js';

const facility = (
  FacilityID: string,
  FacilityName: string,
  FacilityTypeDescription: string,
  fields: Record<string, string> = {},
) => ({
  FacilityID,
  FacilityName,
  FacilityTypeDescription,
  Reservable: 'true',
  Enabled: 'true',
  ...fields,
});
const campground = (id: string, name: string, fields?: Record<string, string>) =>
  facility(id, name, 'Campground', fields);
const says = (FacilityDescription: string) => ({ FacilityDescription });
const tour = (
  TourID: string,
  FacilityID: string,
  TourName: string,
  TourType: string,
  text = '',
) => ({
  TourID,
  FacilityID,
  TourName,
  TourType,
  TourDescription: text,
});
const entry = (id: string, FacilityID: string, name: string, type: string, text = '') => ({
  PermitEntranceID: id,
  FacilityID,
  PermitEntranceName: name,
  PermitEntranceType: type,
  PermitEntranceDescription: text,
});

const site = (CampsiteID: string, FacilityID: string, CampsiteType: string) => ({
  CampsiteID,
  FacilityID,
  CampsiteName: CampsiteID,
  CampsiteType,
  TypeOfUse: 'Overnight',
  CampsiteAccessible: 'false',
  CampsiteLatitude: '0',
  CampsiteLongitude: '0',
  CreatedDate: '2020-01-01',
});

const UTAH = { FacilityLatitude: '39.5', FacilityLongitude: '-111.5' };
const OHIO = { FacilityLatitude: '40.2', FacilityLongitude: '-82.7' };

useDirectory({
  Facilities: appendRows([
    // One place, one record of each kind, none of which says what it is.
    campground('campground', 'Numbat Bend'),
    facility('permit', 'Numbat Rim', 'Permit'),
    facility('tree-permit', 'Numbat Forest', 'Tree Permit'),
    facility('ticket', 'Numbat Cavern', 'Ticket Facility'),
    facility('shuttle', 'Numbat Shuttle', 'Ticket Facility'),
    facility('timed-entry', 'Numbat Road', 'Timed Entry'),
    facility('day-pass', 'Numbat Beach', 'Activity Pass'),
    facility('venue', 'Numbat Lawn', 'Venue Reservations'),
    facility('visitor-center', 'Numbat House', 'Visitor Center'),
    facility('other', 'Numbat Ramp', 'Facility'),
    facility(
      'text',
      'Quiet Ramp',
      'Facility',
      says(
        'The numbat desk: campground, permit, tree permit, ticket, tour, timed entry, day pass, day use, venue, visitor center.',
      ),
    ),
    facility('office', 'Quiet Permit Office', 'Facility', says('Ask about the numbat.')),
    // Every mark RIDB writes for an apostrophe, and a name written without one.
    campground('straight', "Lower O'Gorman Bend"),
    campground('okina', 'Pu\u{2BB}uwaihi Bend'),
    campground('left-quote', 'Hul\u{113}\u{2018}ono Bend'),
    campground('right-quote', 'L\u{12B}hu\u{2019}ono Bend'),
    campground('at-the-end', 'S\u{ED}t\u{2BC} Quokkut Bend'),
    campground('hyphen', "Ma-le'x Bend"),
    campground('two', "Tempi'po'opo Bend"),
    campground('combining', "S'igei\u{301}'xo Bend"),
    campground('possessive', "Dingo's Bend"),
    campground('plain', 'OMALLEY BEND'),
    // Names a caller may write apart, together, or wrong, and records that say the wrong form.
    campground('bilby-1', 'Bilbywood Cove', UTAH),
    campground('bilby-2', 'Bilbywood Point', OHIO),
    campground('bilby-text', 'Quiet Cove', { ...says('A bilby lives in the wood.'), ...UTAH }),
    campground('bilby-ohio', 'Quiet Point', { ...says('A bilby lives in the wood.'), ...OHIO }),
    campground('split', 'Wallaby Flats'),
    campground('split-text', 'Quiet Flats', says('Near wallabyflats.')),
    campground('potoroo', 'North Potoroo Campground'),
    campground('potoroo-text', 'Quiet North', says('The potoroo of noth.')),
    campground('kultarr-1', 'Kultarr Bend'),
    campground('kultarr-2', 'Kultarr Cove'),
    campground('kultarr-text', 'Quiet Bend', says('A kultar burrow, or a kultarr one.')),
    campground('common', 'Quenda Bend'),
    campground('common-1', 'Quiet Lake', says('Quendo rides.')),
    campground('common-2', 'Quiet Creek', says('More quendo rides.')),
    campground('town', 'Dunnart Bend'),
    campground('in-town', 'Quiet Town'),
    campground('only', 'Mulgarawood', says('Named for a mulgara in a wood.')),
    campground('initial', 'S Kowari Shore', { Keywords: 'Bettongs' }),
    campground('pademelon-1', 'Pademelon Bend'),
    campground('pademelon-2', 'Pademelon Cove'),
    campground('coded', 'Quiet Shore', { Keywords: 'PADEMELO,Quiet' }),
  ]),
  FacilityAddresses: appendRows([
    { FacilityAddressID: 'a1', FacilityID: 'in-town', City: 'Dunnarty', AddressStateCode: 'UT' },
  ]),
  // The record that says "bilby wood" has a site of each type; one of the two named Bilbywood has a standard one.
  Campsites: appendRows([
    site('s1', 'bilby-text', 'STANDARD NONELECTRIC'),
    site('s2', 'bilby-text', 'YURT'),
    site('s3', 'bilby-1', 'CABIN NONELECTRIC'),
    site('s4', 'bilby-2', 'STANDARD NONELECTRIC'),
  ]),
  Tours: appendRows([
    tour('depths', 'ticket', 'Numbat Depths', 'Cave Tour'),
    tour('climb', 'ticket', 'Numbat Climb', 'Hike'),
    tour('seat', 'shuttle', 'Numbat Seat', 'Entry Ticket'),
    tour('drive', 'timed-entry', 'Numbat Drive', 'Entry Ticket'),
    tour('bilby', 'ticket', 'Bilbywood Walk', 'Hike'),
    tour('bilby-text', 'ticket', 'Quiet Walk', 'Hike', 'A bilby lives in the wood.'),
  ]),
  PermitEntrances: appendRows([
    entry('gap', 'permit', 'Numbat Gap', 'Trailhead'),
    entry('bilby', 'permit', 'Bilbywood Gap', 'Trailhead'),
    entry('bilby-text', 'permit', 'Quiet Gap', 'Trailhead', 'A bilby lives in the wood.'),
  ]),
  RecAreas: appendRows([
    { RecAreaID: 'bilby', RecAreaName: 'Bilbywood Refuge', Enabled: 'true' },
    {
      RecAreaID: 'bilby-text',
      RecAreaName: 'Quiet Refuge',
      RecAreaDescription: 'A bilby lives in the wood.',
      Enabled: 'true',
    },
  ]),
});

const facilities = async (query: string) =>
  (await call(findFacilitiesTool, { query })).data.facilities.map((row) => row.facility_id);
const campgrounds = async (query: string) =>
  (await call(findCampgroundsTool, { query })).data.campgrounds.map((row) => row.facility_id);

describe('the word for a kind', () => {
  it.each<[word: string, found: string[]]>([
    ['campground', ['campground']],
    ['permit', ['permit', 'tree-permit']],
    ['permits', ['permit', 'tree-permit']],
    ['tree permit', ['tree-permit']],
    ['ticket', ['shuttle', 'ticket', 'timed-entry']],
    ['tour', ['ticket']],
    ['timed entry', ['timed-entry']],
    ['timed-entry', ['timed-entry']],
    ['day pass', ['day-pass']],
    ['day use', ['day-pass']],
    ['venue', ['venue']],
    ['visitor center', ['visitor-center']],
  ])('finds the records of it that never say %s, before one that only does', async (word, ids) => {
    const found = await facilities(`numbat ${word}`);
    expect(found.slice(0, ids.length).sort()).toEqual(ids);
    expect(found.slice(ids.length).filter((id) => id !== 'office')).toEqual(['text']);
  });

  it('counts for less than a name that holds the word, and for more than another record’s', async () => {
    // The office has "permit" in its name and the place only in its text.
    expect((await facilities('numbat permit')).at(-2)).toBe('office');
    expect((await facilities('quiet permit'))[0]).toBe('office');
  });

  it('finds tours by type and by what their desk sells', async () => {
    const tours = async (query: string) =>
      (await call(findToursTool, { query, facility_ids: [] })).data.tours
        .map((row) => row.tour_id)
        .sort();
    expect(await tours('numbat tour')).toEqual([
      'bilby',
      'bilby-text',
      'climb',
      'depths',
      'drive',
      'seat',
    ]);
    expect(await tours('depths cave tour')).toEqual(['depths']);
    expect(await tours('numbat hike')).toEqual(['bilby', 'bilby-text', 'climb']);
    expect(await tours('numbat climb ticket')).toEqual(['climb']);
    expect(await tours('numbat timed entry')).toEqual(['drive']);
  });

  it('finds permit entries by the word permit and by type', async () => {
    const entries = async (query: string) =>
      (await call(findPermitEntriesTool, { query, facility_ids: [] })).data.entries.map(
        (row) => row.entry_id,
      );
    expect(await entries('gap permit numbat trailhead')).toEqual(['gap', 'bilby', 'bilby-text']);
  });

  it('is in what each word matches alone', async () => {
    const { data } = await call(findFacilitiesTool, { query: 'numbat venue xylophone' });
    expect(data.notice).toContain('"numbat" matches 12 records, "venue" matches 2, and');
  });
});

describe('an apostrophe inside a name', () => {
  it.each<[id: string, spellings: string[]]>([
    ['straight', ["O'Gorman", 'O\u{2019}Gorman', 'OGorman', 'O Gorman', 'O`Gorman', 'ogorman']],
    ['okina', ['Pu\u{2BB}uwaihi', "Pu'uwaihi", 'Puuwaihi', 'Pu uwaihi', 'Pu\u{B4}uwaihi']],
    ['left-quote', ['Hul\u{113}\u{2018}ono', "Hule'ono", 'Huleono', 'Hule ono']],
    ['right-quote', ['L\u{12B}hu\u{2019}ono', "Lihu'ono", 'Lihuono', 'Lihu ono', 'Lihu\u{2BC}ono']],
    ['at-the-end', ['S\u{ED}t\u{2BC} Quokkut', "Sit' Quokkut", 'Sit Quokkut']],
    ['hyphen', ["Ma-le'x", 'Ma-lex', 'Ma-le x', "Ma le'x", 'lex']],
    ['two', ["Tempi'po'opo", 'Tempipoopo', 'Tempi po opo', "Tempi'poopo", "Tempipo'opo"]],
    ['combining', ["S'igei\u{301}'xo", "S'ige\u{ED}'xo", "S'igei'xo", 'Sigeixo', 'S igei xo']],
    ['possessive', ["Dingo's", 'Dingo\u{2019}s', 'Dingo\u{2BC}s', 'Dingos', 'Dingo s', 'Dingo']],
    ['plain', ["O'Malley", 'O\u{2BB}Malley', 'OMalley']],
  ])('is found in every spelling: %s', async (id, spellings) => {
    for (const spelling of spellings) expect(await campgrounds(spelling), spelling).toEqual([id]);
    // With the rest of the name, and with each other.
    for (const spelling of spellings) {
      expect(await campgrounds(`${spelling} bend campground`), spelling).toEqual([id]);
    }
    expect(await campgrounds(spellings.join(' '))).toEqual([id]);
  });

  it('leaves an s that is a word of its own to be found apart', async () => {
    // The keyword is Bettongs, which takes no other s, and the name starts with the initial.
    expect(await campgrounds('bettongs s kowari')).toEqual(['initial']);
  });

  it('never leads to a suggestion of what the search takes as equal', async () => {
    const { data } = await call(findCampgroundsTool, { query: 'puuwaihi xylophone' });
    expect(data.notice).not.toContain('Spelled');
    const misspelled = await call(findCampgroundsTool, { query: 'puuwaihe' });
    expect(misspelled.data.notice).toContain('Spelled "puuwaihi", the query matches 1 campground.');
  });
});

describe('a name no match has', () => {
  const noticeOf = async (input: Parameters<typeof findCampgroundsTool.input.parse>[0] & object) =>
    (await call(findCampgroundsTool, input)).data.notice ?? '';

  it.each([
    ['find_campgrounds', findCampgroundsTool, {}, 'campground', 2],
    // Two campgrounds and the desk and the permit with a tour and an entry of the name.
    ['find_facilities', findFacilitiesTool, {}, 'record', 4],
    ['find_tours', findToursTool, { facility_ids: [] }, 'tour', 1],
    ['find_permit_entries', findPermitEntriesTool, { facility_ids: [] }, 'entry', 1],
    ['find_areas', findAreasTool, { area_ids: [] }, 'area', 1],
  ] as const)('is offered in another spelling by %s', async (_name, tool, input, noun, count) => {
    const run = (query: string) =>
      call(
        tool as typeof findToursTool,
        { ...input, query } as { facility_ids: string[]; query: string },
      );
    const { data, text } = await run('bilby wood');
    const hint = `No ${noun} is named "bilby wood"; spelled "bilbywood", the query matches ${count}.`;
    expect(data.notice).toContain(hint);
    expect(plain(text)).toContain(hint);
    // What the notice prints is what the call then returns.
    const again = await run('bilbywood');
    expect(again.data.total).toBe(count);
    expect(again.data.notice ?? '').not.toContain('spelled');
  });

  it('leaves the rows and their order as they are', async () => {
    expect((await campgrounds('bilby wood')).sort()).toEqual(['bilby-ohio', 'bilby-text']);
  });

  it('is offered with one word split, or one respelled', async () => {
    expect(await noticeOf({ query: 'wallabyflats' })).toContain(
      'No campground is named "wallabyflats"; spelled "wallaby flats", the query matches 1.',
    );
    expect(await noticeOf({ query: 'Noth Potoroo campground' })).toContain(
      'No campground is named "Noth Potoroo campground"; spelled "north Potoroo campground", the query matches 2.',
    );
    expect(await noticeOf({ query: 'kultar campground' })).toContain(
      'No campground is named "kultar campground"; spelled "kultarr campground", the query matches 3.',
    );
  });

  it('counts with the call’s other filters, and says nothing when they leave none', async () => {
    expect(await noticeOf({ query: 'bilby wood', state: 'UT' })).toContain(
      'No matching campground is named "bilby wood"; spelled "bilbywood", the query matches 1.',
    );
    const area = { latitude: 40.2, longitude: -82.7, radius_miles: 30 };
    expect(await noticeOf({ query: 'bilby wood', near: area })).toContain('the query matches 1.');
    expect(await noticeOf({ query: 'wallabyflats', reservable: true })).toContain('spelled');
    expect(await noticeOf({ query: 'bilby wood', usage: 'any' })).toContain('the query matches 2.');
    // One of the two has a standard site. Neither has a yurt, which the match does have.
    const ofType = async (type: 'standard' | 'yurt') => {
      const input = { query: 'bilby wood', site_types: [type] };
      const { data } = await call(findCampgroundsTool, input);
      expect(data.campgrounds.map((row) => row.facility_id)).toEqual(['bilby-text']);
      return data.notice ?? '';
    };
    expect(await ofType('standard')).toContain(
      'No campground is named "bilby wood"; spelled "bilbywood", the query matches 1.',
    );
    expect(await ofType('yurt')).not.toContain('spelled');
  });

  it('is offered in every order and past the last page', async () => {
    const hint = 'spelled "bilbywood", the query matches 2.';
    expect(await noticeOf({ query: 'bilby wood', order: 'most_booked' })).toContain(hint);
    expect(await noticeOf({ query: 'bilby wood', limit: 1, offset: 1 })).toContain(hint);
    const past = await noticeOf({ query: 'bilby wood', offset: 9 });
    expect(past).toContain('Offset 9 is past the end: 2 campgrounds match.');
    expect(past).toContain(hint);
  });

  it.each([
    ['a match has it', 'bilbywood cove'],
    ['a match has it in its town', 'dunnarty campground'],
    ['a match has it, its kind included', 'numbat campground'],
    ['one word alone may be meant', 'kultar'],
    ['a match has it as a keyword', 'pademelo campground'],
    ['more records say the word than are named the other', 'quendo rides'],
    ['the answer already holds every record of the other spelling', 'mulgara wood'],
    ['the near word is one of the query’s own', 'kultar kultarr'],
    ['no spelling is near', 'lives bilby'],
  ])('is not offered when %s', async (_why, query) => {
    const { data } = await call(findCampgroundsTool, { query });
    expect(data.total).toBeGreaterThan(0);
    expect(data.notice ?? '').not.toMatch(/spelled/i);
  });

  it('is left to the notice for no match when nothing matches', async () => {
    expect(await noticeOf({ query: 'bilby wood xylophone' })).not.toContain('is named');
    expect(await noticeOf({ query: 'bilby xylophone' })).not.toContain('is named');
  });
});

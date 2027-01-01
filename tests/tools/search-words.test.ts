/**
 * @fileoverview Tests for what the words of a query find, through the finders:
 * the word for a record's kind, a name with an apostrophe in any spelling, and
 * the notice that offers another spelling when no match has the name asked for.
 * @module tests/tools/search-words.test
 */

import type { AnyToolDefinition, z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { findAreasTool } from '@/mcp-server/tools/definitions/find-areas.tool.js';
import { findCampgroundsTool } from '@/mcp-server/tools/definitions/find-campgrounds.tool.js';
import { findFacilitiesTool } from '@/mcp-server/tools/definitions/find-facilities.tool.js';
import { findPermitEntriesTool } from '@/mcp-server/tools/definitions/find-permit-entries.tool.js';
import { findToursTool } from '@/mcp-server/tools/definitions/find-tours.tool.js';
import { appendRows, call, fail, plain, recoveryOf, useDirectory } from './harness.js';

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

/**
 * One made-up unit of each designation, by its short form, in the ways RIDB
 * publishes them: `&` or `and`, singular or plural, historic or historical.
 */
const UNITS: readonly [short: string, ...published: string[]][] = [
  ['NRA', 'National Recreation Area'],
  ['NRRA', 'National River & Recreation Area', 'National River and Recreation Area'],
  ['NM', 'National Monument', 'National Monument & Preserve'],
  ['NS', 'National Seashore'],
  ['NL', 'National Lakeshore'],
  ['NMP', 'National Military Park'],
  ['NB', 'National Battlefield'],
  ['NBP', 'National Battlefield Park'],
  ['NMEM', 'National Memorial'],
  ['NPRES', 'National Preserve'],
  ['NPP', 'National Park & Preserve', 'National Park and Preserve'],
  ['NHP', 'National Historical Park', 'National Historic Park'],
  ['NHS', 'National Historic Site', 'National Historical Site'],
  ['NHT', 'National Historic Trail'],
  ['NST', 'National Scenic Trail'],
  ['NRT', 'National Recreation Trail', 'National Recreational Trail'],
  ['NCA', 'National Conservation Area'],
  ['NHA', 'National Heritage Area'],
  ['NSA', 'National Scenic Area'],
  ['NG', 'National Grassland', 'National Grasslands'],
  ['NR', 'National River'],
  ['NSR', 'National Scenic River', 'National Scenic Riverway', 'National Scenic Riverways'],
  ['WSR', 'Wild and Scenic River', 'Wild & Scenic River', 'National Wild & Scenic River'],
  ['WSA', 'Wilderness Study Area', 'Wilderness Study Areas'],
  ['WMA', 'Wildlife Management Area'],
  ['NMS', 'National Marine Sanctuary'],
  ['NERR', 'National Estuarine Research Reserve'],
  ['NVM', 'National Volcanic Monument'],
  ['NFH', 'National Fish Hatchery'],
  ['SRMA', 'Special Recreation Management Area'],
  ['ACEC', 'Area of Critical Environmental Concern'],
  ['NF', 'National Forest', 'National Forests'],
  ['NP', 'National Park'],
  ['NWR', 'National Wildlife Refuge'],
];

/** 189 characters of different words. */
const LONG_NAME = Array.from({ length: 38 }, (_, i) => `w${String(i).padStart(3, '0')}`).join(' ');

const UTAH = { FacilityLatitude: '39.5', FacilityLongitude: '-111.5' };
const OHIO = { FacilityLatitude: '40.2', FacilityLongitude: '-82.7' };

useDirectory({
  Facilities: appendRows([
    campground('mesa-day', 'Agave Mesa', UTAH),
    campground('mesa-text', 'Agave Utah', OHIO),
    campground('quoll-access', 'Quoll Boat Access', UTAH),
    campground('quoll-ramp', 'Quoll Ramp', {
      ...UTAH,
      ...says('Accessible by boat. A wheelchair fits.'),
    }),
    facility('quoll-th', 'Quoll Pass TH', 'Facility', UTAH),
    facility('quoll-tr', 'Quoll TR 7', 'Facility', UTAH),
    facility('quoll-word', 'Quoll Summit', 'Facility', says('Quoll trail 7')),
    facility('quoll-name', 'Great Quoll Mountains', 'Facility'),
    facility('quoll-near', 'Quollsley', 'Facility', says('Great quollx mountains')),
    facility('quoll-used', 'Quollx Lake', 'Facility'),
    facility('quoll-accessble', 'Quollx Accessble Roof', 'Facility'),
    facility('fen', 'Silver Bower', 'Ticket Facility', UTAH),
    facility('fen-permit', 'Silver Bower', 'Permit', UTAH),
    facility('ridge', 'Sable Ridge', 'Facility', { ParentRecAreaID: 'willow' }),
    facility('different', 'Sable Ridgex', 'Facility'),
    facility('ordinal', 'Seasonal', 'Facility', says('April 15 th')),
    facility('split-head', 'Trail Head', 'Facility', says('Quoll Pass Trail Head')),
    facility('bike', 'Mountain Hiking', 'Facility'),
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
    // Names in Utah, each beside a record in Ohio that says the words the other way.
    campground('kaluta-1', 'Kalutawood Flat', UTAH),
    campground('kaluta-2', 'Kalutawood Bar', UTAH),
    campground('kaluta-text', 'Kaluta Bar', { ...says('It sat on the wood.'), ...OHIO }),
    campground('mulgalara', 'Mulga Lara Bar', UTAH),
    campground('mulgalara-text', 'Quiet Bluff', { ...says('By mulgalara.'), ...OHIO }),
    campground('mulgalara-apart', 'Quiet Glen', {
      ...says('A lara, then a dry flat with a mulga.'),
      ...OHIO,
      Reservable: 'false',
    }),
    campground('several', 'Dalgyteburrow Woylierest Rim', UTAH),
    campground('several-apart', 'Tuan Glen Wongai Hollow Rim', UTAH),
    campground(
      'several-text',
      'Quiet Rim',
      says('A dalgyte burrow, a woylie rest, a tuanglen, a wongaihollow.'),
    ),
    // "Numbat" and "Bandi" are one word here, and "Bandi" is two in the next.
    campground('overlap', 'Numbatbandi Dibbler Rest', UTAH),
    campground('overlap-split', 'Ban Di Shore', UTAH),
    campground('overlap-text', 'Quiet Cape', says('A bandi, and a dibblerrest.')),
    campground('long-1', `Mulga Lara ${LONG_NAME}`),
    campground('long-2', `Mulga Lara ${LONG_NAME}x`),
    campground('short', 'Yallara NRA Flat', UTAH),
    campground('ochoco', 'Ochoco NF-Ochoco East', UTAH),
    campground('saddle', 'Saddle (NM)'),
    campground('combined', 'Orchid Mtn NRA'),
    campground('crescent', 'Crescent Rec Site'),
    campground('station', 'Crescent Station', says('Crescent Recreation Site')),
    facility('desk', 'Yallara Desk', 'Ticket Facility'),
    facility('yallara', 'Yallara Wild', 'Permit'),
  ]),
  FacilityAddresses: appendRows([
    { FacilityAddressID: 'a1', FacilityID: 'in-town', City: 'Dunnarty', AddressStateCode: 'UT' },
  ]),
  // The record that says "bilby wood" has a site of each type; one of the two named Bilbywood has a standard one.
  Campsites: appendRows([
    { ...site('mesa-site', 'mesa-day', 'STANDARD NONELECTRIC'), TypeOfUse: 'Day' },
    site('s1', 'bilby-text', 'STANDARD NONELECTRIC'),
    site('s2', 'bilby-text', 'YURT'),
    site('s3', 'bilby-1', 'CABIN NONELECTRIC'),
    site('s4', 'bilby-2', 'STANDARD NONELECTRIC'),
    site('s5', 'kaluta-1', 'CABIN NONELECTRIC'),
    site('s6', 'kaluta-2', 'STANDARD NONELECTRIC'),
    { ...site('s7', 'mulgalara', 'STANDARD NONELECTRIC'), TypeOfUse: 'Day' },
  ]),
  Tours: appendRows([
    tour('tower', 'fen', 'Tower', 'Walk', 'Accessible by boat'),
    tour('bowery', 'desk', 'Bowery', 'Walk'),
    tour('depths', 'ticket', 'Numbat Depths', 'Cave Tour'),
    tour('climb', 'ticket', 'Numbat Climb', 'Hike'),
    tour('seat', 'shuttle', 'Numbat Seat', 'Entry Ticket'),
    tour('drive', 'timed-entry', 'Numbat Drive', 'Entry Ticket'),
    tour('bilby', 'ticket', 'Bilbywood Walk', 'Hike'),
    tour('bilby-text', 'ticket', 'Quiet Walk', 'Hike', 'A bilby lives in the wood.'),
    { ...tour('kaluta', 'desk', 'Kalutawood Walk', 'Hike'), TourDuration: '45' },
    { ...tour('kaluta-long', 'desk', 'Kalutawood Trek', 'Hike'), TourDuration: '240' },
    tour('kaluta-unstated', 'desk', 'Kalutawood Stroll', 'Hike'),
    tour('ochoco', 'desk', 'Ochoco NF-Ochoco East', 'Hike'),
    tour('saddle', 'desk', 'Saddle (NM)', 'Hike'),
  ]),
  PermitEntrances: appendRows([
    entry('capital', 'fen-permit', 'Washington', 'Trailhead'),
    entry('tower', 'fen-permit', 'Tower', 'Trailhead', 'Accessible by boat'),
    entry('bowery', 'yallara', 'Bowery', 'Trailhead'),
    entry('gap', 'permit', 'Numbat Gap', 'Trailhead'),
    entry('bilby', 'permit', 'Bilbywood Gap', 'Trailhead'),
    entry('bilby-text', 'permit', 'Quiet Gap', 'Trailhead', 'A bilby lives in the wood.'),
    entry('kaluta', 'yallara', 'Kalutawood Gap', 'Trailhead'),
    entry('ochoco', 'yallara', 'Ochoco NF-Ochoco East', 'Trailhead'),
    entry('saddle', 'yallara', 'Saddle (NM)', 'Trailhead'),
  ]),
  RecAreas: appendRows([
    { RecAreaID: 'willow', RecAreaName: 'Willow Reserve', Enabled: 'true' },
    { RecAreaID: 'willowx', RecAreaName: 'Willowx', Enabled: 'true' },
    { RecAreaID: 'kaluta', RecAreaName: 'Kalutawood Refuge', Enabled: 'true' },
    { RecAreaID: 'ochoco', RecAreaName: 'Ochoco NF-Ochoco East', Enabled: 'true' },
    { RecAreaID: 'saddle', RecAreaName: 'Saddle (NM)', Enabled: 'true' },
    { RecAreaID: 'bilby', RecAreaName: 'Bilbywood Refuge', Enabled: 'true' },
    {
      RecAreaID: 'bilby-text',
      RecAreaName: 'Quiet Refuge',
      RecAreaDescription: 'A bilby lives in the wood.',
      Enabled: 'true',
    },
    ...UNITS.flatMap(([, ...published]) =>
      published.map((name) => ({
        RecAreaID: `Monjon ${name}`,
        RecAreaName: `Monjon ${name}`,
        Enabled: 'true',
      })),
    ),
    ...[
      'Ningaui Mountain National Park',
      'Ningaui Point National Seashore',
      'Ningaui Mountains-Desert National Monument',
      "Ningaui Nat'l WSR River",
      'Ningaui Rec Area',
    ].map((name) => ({ RecAreaID: name, RecAreaName: name, Enabled: 'true' })),
    {
      RecAreaID: 'Ningaui in the N.M.',
      RecAreaName: 'Ningaui Bluff',
      RecAreaDescription: 'Ningaui of the desert N.M. side.',
      Enabled: 'true',
    },
  ]),
});

const facilities = async (query: string) =>
  (await call(findFacilitiesTool, { query })).data.facilities.map((row) => row.facility_id);
const campgrounds = async (query: string) =>
  (await call(findCampgroundsTool, { query })).data.campgrounds.map((row) => row.facility_id);

describe('search by state, access and name', () => {
  it.each([findToursTool, findPermitEntriesTool])(
    'finds the parent name and state on $name',
    async (tool: AnyToolDefinition) => {
      const { data, text } = await call(tool, { query: 'Silver Bowery UT' });
      expect(data.notice).toContain('Spelled "Silver bower UT"');
      expect(plain(text)).toContain('Spelled "Silver bower UT"');
      const corrected = await call(tool, {
        query: 'Silver Bower accessible UT',
        sections: ['basics'],
      });
      expect(corrected.data.total).toBe(1);
      expect(corrected.data.notice).toContain('by location');
      expect((await call(tool, { query: 'Silver Bower OH' })).data.total).toBe(0);
    },
  );

  it.each(['Washington DC', 'Washington, DC', 'Washington D.C.'])(
    'does not correct %s to the state of Washington',
    async (query) => {
      const scope = { facility_ids: [], entry_ids: [] };
      const { data, text } = await call(findPermitEntriesTool, { ...scope, query });
      expect(data.total).toBe(0);
      expect(data.notice).not.toMatch(/spelled "washington"/i);
      expect(text).not.toMatch(/spelled "washington"/i);
      expect(
        (await call(findPermitEntriesTool, { ...scope, query: 'Washington' })).data.total,
      ).toBeGreaterThan(0);
    },
  );

  it('prefers an abbreviated name to a split in the description', async () => {
    const { data } = await call(findFacilitiesTool, { query: 'Quoll Pass trailhead' });
    expect(data.notice).toContain('Spelled "Quoll Pass TH", the query matches 1');
    expect(await facilities('Quoll Pass T.H.')).toEqual(['quoll-th']);
    expect(await facilities('Quoll TR 7')).toEqual(['quoll-tr', 'quoll-word']);
    expect(
      (await call(findFacilitiesTool, { query: 'Quoll trail 7', state: 'OH' })).data.notice,
    ).not.toContain('Quoll TR');
  });

  it.each([
    'April 15 trailhead',
    'Sable Willowx',
    'mountain biking',
    'Quollx Lake',
    'Quollx campground',
  ])('does not suggest another place for %s', async (query) => {
    expect((await call(findFacilitiesTool, { query })).data.notice ?? '').not.toMatch(/spelled/i);
  });

  it('explains location only for campgrounds that survive the site filters', async () => {
    const query = 'Agave Utah';
    const overnight = await call(findCampgroundsTool, { query });
    expect(overnight.data.campgrounds).toMatchObject([{ facility_id: 'mesa-text' }]);
    expect(overnight.data.notice ?? '').not.toContain('by location');
    expect(overnight.text).not.toContain('by location');
    const all = await call(findCampgroundsTool, { query, usage: 'any' });
    expect(all.data.total).toBe(2);
    expect(all.data.notice).toContain('by location (UT)');
    expect(all.text).toContain('by location (UT)');
  });

  it('keeps state notices on a page past the end', async () => {
    const { data } = await call(findCampgroundsTool, {
      query: 'Quoll UT campground',
      limit: 500,
      offset: 2,
    });
    expect(data.total).toBe(2);
    expect(data.notice).toContain('past the end');
    expect(data.notice).toContain('by location');
    const failure = await fail(findCampgroundsTool, { query: 'Quoll UT', state: 'Utha' });
    const hint = recoveryOf(findCampgroundsTool, 'unknown_state');
    expect(failure.data).toMatchObject({ reason: 'unknown_state', recovery: { hint } });
    expect(failure.text).toContain(hint);
  });

  it('requires both terms of wheelchair-accessible and keeps index tokens private', async () => {
    expect(await campgrounds('Quoll wheelchair-accessible UT')).toEqual(['quoll-ramp']);
    expect(await campgrounds('Quoll wheelchair-accessible OH')).toEqual([]);
    for (const word of ['accessible0', 'stateUT0', '\u{E000}accessible0', '\u{E000}stateUT0']) {
      expect(await facilities(word)).toEqual([]);
    }
  });
  it.each([
    'accessible',
    'accessibility',
    'accessibly',
    'accessable',
    'accesible',
    'acessable',
    'accessble',
    'accessibilty',
    'accesable',
    'accessibiliy',
    'accesibile',
    'accessibile',
    'accessbile',
  ])('matches %s to other spellings in RIDB', async (word) => {
    expect(await facilities(`Quollx ${word}`)).toEqual(['quoll-accessble']);
  });
  it('separates accessibility from access', async () => {
    expect(await campgrounds('Quoll accessible')).toEqual(['quoll-ramp']);
  });

  it('finds places whose text omits their state', async () => {
    expect((await campgrounds('Quoll Utah')).sort()).toEqual(['quoll-access', 'quoll-ramp']);
  });

  it('suggests a trail abbreviation when there is a description match', async () => {
    const { data } = await call(findFacilitiesTool, { query: 'Quoll trail 7' });
    expect(data.notice).toContain('spelled "Quoll TR 7", the query matches 2');
  });

  it('corrects a word another place uses', async () => {
    const { data } = await call(findFacilitiesTool, { query: 'Great Quollx Mountains' });
    expect(data.notice).toContain('spelled "Great quoll Mountains"');
  });

  it('keeps boat access, the full trail word and an explicit state filter literal', async () => {
    expect((await campgrounds('Quoll access')).sort()).toEqual(['quoll-access', 'quoll-ramp']);
    expect(await facilities('Quoll trail 7')).toEqual(['quoll-word']);
    expect((await call(findCampgroundsTool, { query: 'Quoll', state: 'OH' })).data.total).toBe(0);
  });
});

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
      (await call(findToursTool, { query, facility_ids: [], tour_ids: [] })).data.tours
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
      (
        await call(findPermitEntriesTool, { query, facility_ids: [], entry_ids: [] })
      ).data.entries.map((row) => row.entry_id);
    expect(await entries('gap permit numbat trailhead')).toEqual(['gap', 'bilby', 'bilby-text']);
  });

  it('is in what each word matches alone', async () => {
    const { data } = await call(findFacilitiesTool, { query: 'numbat venue xylophone' });
    expect(data.notice).toContain('"numbat" matches 12 records, "venue" matches 2, and');
  });
});

describe('the short form of a designation', () => {
  const areas = async (query: string) =>
    (await call(findAreasTool, { query, area_ids: [] })).data.areas.map((row) => row.area_id);

  it.each(UNITS)('finds the units of it first: %s', async (short, ...published) => {
    const names = published.map((name) => `Monjon ${name}`).sort();
    for (const query of [`Monjon ${short}`, `monjon ${short.toLowerCase()}.`]) {
      const found = await areas(query);
      expect(found.slice(0, names.length).sort(), query).toEqual(names);
    }
  });

  it('asks for the words of a designation together', async () => {
    // A longer designation can hold a shorter one, and comes after it.
    expect(await areas('Monjon NB')).toEqual([
      'Monjon National Battlefield',
      'Monjon National Battlefield Park',
    ]);
    expect(await areas('Monjon NBP')).toEqual(['Monjon National Battlefield Park']);
  });

  it.each<[query: string, found: string[]]>([
    ['Ningaui Natl Park', ['Ningaui Mountain National Park']],
    ["Ningaui Nat'l Park", ['Ningaui Mountain National Park']],
    ['Ningaui Mtn NP', ['Ningaui Mountain National Park']],
    ['ningaui mtn. n.p.', ['Ningaui Mountain National Park']],
    ['Ningaui Pt NS', ['Ningaui Point National Seashore']],
    ['Ningaui Pt. Natl Seashore', ['Ningaui Point National Seashore']],
    ['Ningaui N S', ['Ningaui Point National Seashore']],
    ['Ningaui Mtns-Desert NM', ['Ningaui Mountains-Desert National Monument']],
    ['Ningaui/Mtns NM', ['Ningaui Mountains-Desert National Monument']],
    // Published short, typed short.
    ["Ningaui Nat'l WSR", ["Ningaui Nat'l WSR River"]],
    ['Ningaui Rec. Area', ['Ningaui Rec Area']],
    ['Monjon Natl Rec Area', ['Monjon National Recreation Area']],
    // Two designations, a small word between, a word typed twice.
    ['Monjon NRA of the natl rec area', ['Monjon National Recreation Area']],
    ['Monjon and the NVM NVM', ['Monjon National Volcanic Monument']],
  ])('works with other words and other short forms: %s', async (query, ids) => {
    expect((await areas(query)).slice(0, ids.length)).toEqual(ids);
  });

  it('still finds text written with its marks', async () => {
    const found = await areas('Ningaui N.M.');
    expect(found).toContain('Ningaui in the N.M.');
    expect(found[0]).toBe('Ningaui Mountains-Desert National Monument');
  });

  it('is found alone, and only the short form widens', async () => {
    expect(await areas('NVM')).toEqual(['Monjon National Volcanic Monument']);
    // "Rec" published short isn't what someone means who types the word in full.
    expect(await areas('Ningaui recreation area')).toEqual([]);
  });

  it('is counted with its written form when nothing matches', async () => {
    const { data, text } = await call(findAreasTool, { query: 'Xylophone NVM', area_ids: [] });
    const counts = 'Alone, "Xylophone" matches 0 areas and "NVM" matches 1.';
    expect(data.notice).toContain(counts);
    expect(plain(text)).toContain(counts);
  });

  it.each<[name: string, tool: AnyToolDefinition]>([
    ['find_campgrounds', findCampgroundsTool],
    ['find_facilities', findFacilitiesTool],
    ['find_tours', findToursTool],
    ['find_permit_entries', findPermitEntriesTool],
    ['find_areas', findAreasTool],
  ])('that is a state’s code as well is said to be read as more by %s', async (_name, tool) => {
    const hint =
      'NM in the query is read as "national monument" too. For New Mexico, leave it out of the query and pass state: NM.';
    for (const query of ['Ningaui NM', 'ningaui, n.m.', 'Ningaui-NM', 'xylophone nm 87501']) {
      const { data, text } = await call(tool, { query });
      expect(data.notice, query).toContain(hint);
      expect(plain(text), query).toContain(hint);
    }
    // With a state there is nothing to mix up, and no other short form is one's code.
    const asked = [
      { query: 'Ningaui NM', state: 'UT' },
      { query: 'Ningaui national monument' },
      { query: `Ningaui ${UNITS.flatMap(([short]) => (short === 'NM' ? [] : short)).join(' ')}` },
      { query: 'Ningaui natl mtn mtns pt rec' },
    ];
    for (const input of asked) {
      const { data } = await call(tool, input);
      expect(data.notice ?? '', input.query).not.toContain('is read as');
    }
  });

  it('counts as what a record is called, so no other spelling is offered', async () => {
    const { data } = await call(findAreasTool, { query: 'Ningaui Mtn NP', area_ids: [] });
    expect(data.notice ?? '').not.toMatch(/spelled/i);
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

  it.each<[name: string, tool: AnyToolDefinition, input: object, noun: string, count: number]>([
    ['find_campgrounds', findCampgroundsTool, {}, 'campground', 2],
    // Two campgrounds and the desk and the permit with a tour and an entry of the name.
    ['find_facilities', findFacilitiesTool, {}, 'record', 4],
    ['find_tours', findToursTool, { facility_ids: [] }, 'tour', 1],
    ['find_permit_entries', findPermitEntriesTool, { facility_ids: [] }, 'entry', 1],
    ['find_areas', findAreasTool, { area_ids: [] }, 'area', 1],
  ])('is offered in another spelling by %s', async (_name, tool, input, noun, count) => {
    const run = (query: string) => call(tool, { ...input, query });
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

describe('a name typed another way that matches nothing', () => {
  it('keeps a successful full spelling even when the short form finds another place', async () => {
    const { data } = await call(findCampgroundsTool, { query: 'Crescent Recreation Site' });
    expect(data.campgrounds.map((row) => row.facility_id)).toEqual(['station']);
    expect(data.notice ?? '').not.toContain('Rec Site');
  });

  it.each<[tool: AnyToolDefinition, filters: object, noun: string]>([
    [findCampgroundsTool, { state: 'UT' }, 'campground'],
    [findFacilitiesTool, { kinds: ['campground'] }, 'record'],
    [findToursTool, { facility_ids: ['desk'] }, 'tour'],
    [findPermitEntriesTool, { facility_ids: ['yallara'] }, 'entry'],
    [findAreasTool, {}, 'area'],
  ])('offers the short form with the same filters on $name', async (tool, filters, noun) => {
    const run = (query: string) => call(tool, { ...filters, query });
    const { data, text } = await run('Ochoco National Forest-Ochoco East');
    const short = 'Ochoco NF-Ochoco East';
    const hint = `Spelled "${short}", the query matches 1 ${noun}.`;
    expect(data.total).toBe(0);
    expect(data.notice).toContain(hint);
    expect(plain(text)).toContain(hint);
    expect((await run(short)).data.total).toBe(1);
  });

  it('combines a contraction with a designation and skips a filtered-out spelling', async () => {
    expect((await offered({ query: 'Orchid Mountain National Recreation Area' }))?.ids).toEqual([
      'combined',
    ]);
    expect(
      await offered({ query: 'Ochoco National Forest-Ochoco East', state: 'OH' }),
    ).toBeUndefined();
  });

  it.each([
    findAreasTool,
    findFacilitiesTool,
    findCampgroundsTool,
    findToursTool,
    findPermitEntriesTool,
  ])(
    'warns when a suggested designation can also name a state on $name',
    async (tool: AnyToolDefinition) => {
      const { data, text } = await call(tool, { query: 'Saddle (National Monument)' });
      expect(data.total).toBe(0);
      expect(data.notice).toContain('Saddle (NM)');
      expect(data.notice).toContain('NM can also mean New Mexico');
      expect(plain(text)).toContain('NM can also mean New Mexico');
      const other = await call(tool, { query: 'Ochoco National Forest-Ochoco East' });
      expect(other.data.notice).not.toContain('New Mexico');
    },
  );

  it.each<[tool: AnyToolDefinition, scope: string]>([
    [findCampgroundsTool, 'including unlisted campgrounds and all site usages'],
    [findFacilitiesTool, 'including unlisted records'],
    [findToursTool, 'including unlisted tours'],
    [findPermitEntriesTool, 'including entries of unlisted facilities'],
    [findAreasTool, 'Word counts ignore filters.'],
  ])('explains the scope of individual words on $name', async (tool, scope) => {
    const { data, text } = await call(tool, { query: 'Ochoco zzqx' });
    expect(data.notice).toContain(scope);
    expect(plain(text)).toContain(scope);
  });
  type CampgroundInput = z.input<typeof findCampgroundsTool.input> & { query: string };
  /** The spelling a call offers, checked against the same call with it. */
  async function offered(input: CampgroundInput) {
    const { data } = await call(findCampgroundsTool, input);
    expect(data.total, input.query).toBe(0);
    const hint = /Spelled "([^"]+)", the query matches ([\d,]+) campgrounds?\./.exec(
      data.notice ?? '',
    );
    if (!hint) return;
    const again = await call(findCampgroundsTool, { ...input, query: hint[1] as string });
    expect(again.data.total, hint[0]).toBe(Number(hint[2]));
    return { text: hint[1], ids: again.data.campgrounds.map((row) => row.facility_id).sort() };
  }

  it.each<[name: string, tool: AnyToolDefinition, input: object, matches: string]>([
    ['find_campgrounds', findCampgroundsTool, { state: 'UT' }, '2 campgrounds'],
    ['find_facilities', findFacilitiesTool, { kinds: ['ticket'] }, '1 record'],
    ['find_tours', findToursTool, {}, '3 tours'],
    // One is short enough, one is too long, and one records no length.
    ['find_tours', findToursTool, { max_minutes: 60 }, '1 tour'],
    ['find_permit_entries', findPermitEntriesTool, {}, '1 entry'],
    ['find_areas', findAreasTool, {}, '1 area'],
  ])('is offered run together by %s', async (_name, tool, input, matches) => {
    const run = (query: string) => call(tool, { ...input, query });
    const { data, text } = await run('kaluta wood');
    const hint = `Spelled "kalutawood", the query matches ${matches}.`;
    expect(data.total).toBe(0);
    expect(data.notice).toContain(hint);
    expect(plain(text)).toContain(hint);
    expect((await run('kalutawood')).data.total).toBe(Number.parseInt(matches, 10));
  });

  it('is offered beside the filter to drop, after what each word matches', async () => {
    const { data } = await call(findCampgroundsTool, { query: 'Kaluta Wood', state: 'UT' });
    expect(data.notice).toMatch(
      /^No campground matched\. Without state, 1 matches\. Alone, "Kaluta" matches 1 campground and "Wood" matches \d+\. Spelled "kalutawood", the query matches 2 campgrounds\./,
    );
  });

  it('is offered split, with several words changed, and with one put right as well', async () => {
    const utah = { state: 'UT' };
    expect(await offered({ ...utah, query: 'mulgalara bar', usage: 'any' })).toEqual({
      text: 'mulga lara bar',
      ids: ['mulgalara'],
    });
    expect(await offered({ ...utah, query: 'dalgyte burrow woylie rest rim' })).toEqual({
      text: 'dalgyteburrow woylierest rim',
      ids: ['several'],
    });
    expect(await offered({ ...utah, query: 'tuanglen wongaihollow rim' })).toEqual({
      text: 'tuan glen wongai hollow rim',
      ids: ['several-apart'],
    });
    // Splitting "bandi" as well is left out, since the join has taken it.
    expect(await offered({ ...utah, query: 'numbat bandi dibblerrest' })).toEqual({
      text: 'numbatbandi dibbler rest',
      ids: ['overlap'],
    });
    // No record says "kalutta", and none in Utah says "kaluta wood" either.
    expect(await offered({ ...utah, query: 'kalutta wood' })).toEqual({
      text: 'kalutawood',
      ids: ['kaluta-1', 'kaluta-2'],
    });
  });

  it.each<[typed: string, text: string]>([
    ['kaluta-wood', 'kalutawood'],
    ["Kaluta Wood's", 'kalutawoods'],
    ['kaluta wood flat campground', 'kalutawood flat campground'],
    ['the kaluta wood', 'kalutawood'],
    // Together they are a short form, which the name has.
    ['yallara N RA', 'yallara nra'],
  ])('is read with its marks and its other words: %s', async (typed, text) => {
    expect((await offered({ query: typed, state: 'UT' }))?.text).toBe(text);
  });

  it('counts with every filter of the call', async () => {
    const near = { latitude: 39.5, longitude: -111.5, radius_miles: 30 };
    expect((await offered({ query: 'kaluta wood', near }))?.ids).toEqual(['kaluta-1', 'kaluta-2']);
    // One of the two has a cabin, neither a yurt.
    const cabin = { query: 'kaluta wood', site_types: ['cabin' as const] };
    expect((await offered(cabin))?.ids).toEqual(['kaluta-1']);
    expect((await offered({ ...cabin, near, state: 'UT' }))?.ids).toEqual(['kaluta-1']);
    expect(await offered({ ...cabin, site_types: ['yurt'] })).toBeUndefined();
    expect(await offered({ query: 'kaluta wood', state: 'CA' })).toBeUndefined();
    const rig = { type: 'trailer' as const, length_ft: 20 };
    expect(await offered({ query: 'kaluta wood', rig })).toBeUndefined();
  });

  it('counts a word put right the same way, and says when only the other filters are in the way', async () => {
    const noticeOf = async (input: CampgroundInput) =>
      (await call(findCampgroundsTool, input)).data.notice ?? '';
    expect((await offered({ query: 'kalutawod', state: 'UT' }))?.ids).toEqual([
      'kaluta-1',
      'kaluta-2',
    ]);
    const cabin = { query: 'kalutawod', site_types: ['cabin' as const] };
    expect((await offered(cabin))?.ids).toEqual(['kaluta-1']);
    const near = { latitude: 40.2, longitude: -82.7, radius_miles: 30 };
    for (const filters of [
      { state: 'CA' },
      { near },
      { reservable: false },
      { site_types: ['yurt' as const] },
      { rig: { type: 'trailer' as const, length_ft: 20 }, state: 'UT' },
    ]) {
      expect(await noticeOf({ query: 'kalutawod', ...filters })).toContain(
        'Spelled "kalutawood", the query matches 2 campgrounds, but none that pass the other filters.',
      );
    }
    expect(await noticeOf({ query: 'dalgyteburow', state: 'CA' })).toContain(
      'Spelled "dalgyteburrow", the query matches 1 campground, but it doesn\'t pass the other filters.',
    );
    // The one record of that name has day-use sites alone, and the call is for overnight ones.
    for (const filters of [{}, { state: 'UT' }, { state: 'CA' }]) {
      expect(await noticeOf({ query: 'mulgga lara bar', ...filters })).toContain(
        'Spelled "mulga lara bar", the query matches 1 campground that this search leaves out.',
      );
    }
    expect(await noticeOf({ query: 'mulga lara bar' })).toContain(
      'with usage: any, 1 campground matches.',
    );
    expect(await noticeOf({ query: 'mulgga lara bar', usage: 'any' })).toContain(
      'Spelled "mulga lara bar", the query matches 1 campground.',
    );
  });

  it.each([
    ['no form of it is in use', 'quiet numbat', {}],
    ['the words run together are two numbers', 'numbat 2 0', { state: 'UT' }],
    ['the word is only the kind of place', 'kowari campground', { state: 'UT' }],
    ['the query is one letter', 'z', {}],
    // In Ohio "mulga" and "lara" are far apart in one text, and only Utah has Mulga Lara Bar.
    ['records hold the two words of a split one only apart', 'mulgalara', { reservable: false }],
  ])('is not offered when %s', async (_why, query, filters) => {
    expect(await offered({ query, ...filters })).toBeUndefined();
  });

  it('is left out when the IDs asked about already say why nothing matched', async () => {
    const input = { query: 'kaluta wood', facility_ids: ['no-such-desk'] };
    for (const tool of [findToursTool, findPermitEntriesTool]) {
      const { data } = await call(tool as AnyToolDefinition, input);
      expect(data.notice).toContain('no-such-desk');
      expect(data.notice).not.toContain('Spelled');
    }
    // One that exists is a filter like any other.
    const { data } = await call(findToursTool, { ...input, facility_ids: ['desk'], tour_ids: [] });
    expect(data.notice).toContain('Spelled "kalutawood", the query matches 3 tours.');
  });

  it('takes a query as long as one can be', async () => {
    const pairs = Array.from({ length: 14 }, (_, i) => `ka${i}luta wo${i}od`).join(' ');
    const query = `kaluta wood ${pairs}`.slice(0, 200);
    expect(query).toHaveLength(200);
    expect(await offered({ query, state: 'UT' })).toBeUndefined();
    const letters = Array.from({ length: 100 }, (_, i) => String.fromCodePoint(0x4e00 + i));
    expect(await offered({ query: letters.join(' ') })).toBeUndefined();
    // Split, the first is 200 characters and the second 201, which no call takes.
    expect(`mulgalara ${LONG_NAME}`).toHaveLength(199);
    expect((await offered({ query: `mulgalara ${LONG_NAME}` }))?.ids).toEqual(['long-1']);
    expect(await offered({ query: `mulgalara ${LONG_NAME}x` })).toBeUndefined();
  });
});

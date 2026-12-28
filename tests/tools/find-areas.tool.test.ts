/**
 * @fileoverview Tests for `recreation_find_areas` over the fixture directory and
 * `more-records/`: 19 areas. Expected values were read off the published CSV
 * rows, and pages off the sitemaps of 2026-12-22. Every successful call also
 * checks `content[]` against `structuredContent`; see `harness.ts`.
 * @module tests/tools/find-areas.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { findAreasTool } from '@/mcp-server/tools/definitions/find-areas.tool.js';
import { findCampgroundsTool } from '@/mcp-server/tools/definitions/find-campgrounds.tool.js';
import { findFacilitiesTool } from '@/mcp-server/tools/definitions/find-facilities.tool.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import {
  appendRows,
  call,
  factsOf,
  fail,
  publishPages,
  records,
  recoveryOf,
  useDirectory,
} from './harness.js';
import { REAL_PAGES, withMoreRecords } from './more-records.js';

type ToolInput = z.input<typeof findAreasTool.input>;
/** `area_ids` has a default, which its preprocess step hides from the type. */
type Input = Partial<ToolInput>;

const find = (input: Input = {}) => call(findAreasTool, { limit: 100, ...input } as ToolInput);
const ids = async (input: Input) => (await find(input)).data.areas.map(({ area_id }) => area_id);
const sortedIds = async (input: Input) => (await ids(input)).sort();
const noticeOf = async (input: Input) => (await find(input)).data.notice ?? '';
/** The one area with an ID. */
async function getOne(areaId: string, input: Input = {}) {
  const { data, text } = await find({ area_ids: [areaId], ...input });
  const [area] = data.areas;
  if (!area || data.areas.length > 1) throw new Error(`${data.areas.length} areas: ${areaId}`);
  return { area, text };
}

const CARIBOU_TARGHEE = '1024';
const INYO = '1064';
const COCONINO = '1092';
const MOAB = '16330';
const OKANOGAN_WENATCHEE = '16822';
const CANYONLANDS = '2616';
const POMONA_LAKE = '273';
const PICTURED_ROCKS = '2895';
const YOSEMITE = '2991';
const GRAND_STAIRCASE = '3120';

/** In Moab: 0.9 miles from the field office's point and 28.9 from Canyonlands'. */
const IN_MOAB = { latitude: 38.5733, longitude: -109.5498 };

const CENTRE_POINT_NOTICE =
  "Distances are to each area's centre point; a large forest or park can begin far closer.";

/** The fields each section adds. */
const SECTION_FIELDS = {
  description: ['description', 'directions', 'last_updated'],
  contact: ['addresses', 'email', 'phone'],
  activities: ['activities'],
  links: ['links'],
};
type Section = keyof typeof SECTION_FIELDS;

describe('recreation_find_areas', () => {
  const directory = useDirectory(withMoreRecords());

  it('lists every area by name', async () => {
    const { data } = await find({ limit: 3 });
    expect(data.areas.map(({ name }) => name)).toEqual([
      'Canyon Ferry Lake',
      'Canyonlands National Park',
      'Caribou-Targhee National Forest',
    ]);
    expect(data).toMatchObject({
      total: 19,
      next_offset: 3,
      not_found: [],
      sorted_by: 'name',
      applied_filters: {},
      attribution: 'Data Source: Recreation.gov, https://www.recreation.gov',
      data_as_of: '2026-12-21',
    });
    expect(data).not.toHaveProperty('hidden_unlisted');
  });

  it('carries one area’s values under their own labels, and no section unasked', async () => {
    const { area, text } = await getOne(COCONINO);
    expect(area).toEqual({
      area_id: COCONINO,
      name: 'Coconino National Forest Recreation',
      agency: 'FS',
      states: ['AZ'],
      state_source: 'address',
      latitude: 35.2,
      longitude: -111.45,
      facility_counts: { campground: 1, tree_permit: 1 },
      page_url: 'https://www.recreation.gov/gateways/1092',
    });
    const [record = ''] = records(text);
    expect(factsOf(record)).toMatchObject({
      'Area ID': COCONINO,
      Agency: 'FS',
      States: 'AZ',
      'State source': 'address',
      Latitude: '35.2',
      Longitude: '-111.45',
      Facilities: expect.stringMatching(/^(?=.*\bcampground 1\b)(?=.*\btree_permit 1\b)/),
    });
    expect(record).not.toMatch(/Description|Directions|Fees|Phone|Addresses|Activities|Links/);
  });

  describe('states', () => {
    it.each([
      [CARIBOU_TARGHEE, ['ID', 'UT', 'WY']],
      ['1050', ['KY', 'VA', 'WV']],
    ])('are all a forest’s addresses name: %s', async (areaId, states) => {
      const { area } = await getOne(areaId);
      expect([...area.states].sort()).toEqual(states);
      expect(area.state_source).toBe('address');
      for (const state of states) expect(await ids({ state })).toContain(areaId);
    });

    it('come from the point when there is no address', async () => {
      const { area } = await getOne(GRAND_STAIRCASE, { include: ['contact'] });
      expect(area).toMatchObject({ states: ['UT'], state_source: 'coordinates', addresses: [] });
      expect(await sortedIds({ state: 'utah' })).toEqual(
        [CARIBOU_TARGHEE, CANYONLANDS, MOAB, GRAND_STAIRCASE].sort(),
      );
    });
  });

  describe('sections', () => {
    it('dates each agency record separately from the directory', async () => {
      const { data, text } = await find({
        area_ids: [MOAB, PICTURED_ROCKS],
        include: ['description', 'activities'],
      });
      expect(data.data_as_of).toBe('2026-12-21');
      expect(data.areas.map((area) => [area.area_id, area.last_updated])).toEqual([
        [MOAB, '2026-02-25'],
        [PICTURED_ROCKS, '2026-03-27'],
      ]);
      expect(records(text).map((row) => factsOf(row)['Last updated'])).toEqual([
        '2026-02-25',
        '2026-03-27',
      ]);
    });

    it('description brings directions, fees, and the stay limit', async () => {
      const { area: moab, text } = await getOne(MOAB, { include: ['description'] });
      expect(moab.stay_limit).toBe('14 Day camping limit and then you must move 30 miles away');
      expect(moab.description).toMatch(/^Located in the heart of the Colorado Plateau/);
      expect(moab.directions).toMatch(/^Within the town of Moab, drive south/);
      expect(moab).not.toHaveProperty('fees');
      expect(factsOf(records(text)[0] ?? '')).toMatchObject({ 'Stay limit': moab.stay_limit });

      const staircase = await getOne(GRAND_STAIRCASE, { include: ['description'] });
      expect(staircase.area.fees).toBe('No fees.');
      expect(staircase.area.description).toMatch(/^#### About The Monument\n\nThe Monument/);
      expect(staircase.area.directions).toContain('The Monument is **remote**');
      expect(staircase.area).not.toHaveProperty('stay_limit');
      for (const label of ['Description', 'Directions', 'Fees']) {
        expect(staircase.text).toContain(`\n**${label}**\n\n`);
      }
    });

    it('contact brings the phone, the email, and the addresses, the physical one first', async () => {
      const { area, text } = await getOne(PICTURED_ROCKS, { include: ['contact'] });
      expect(area).toMatchObject({ phone: '555-555-0100', email: 'office@example.org' });
      // The export has MI under PostalCode and 49862 under AddressStateCode.
      const place = { city: 'Munising', state: 'MI', postal_code: '49862', country: 'USA' };
      expect(area.addresses).toEqual([
        { type: 'Physical', street: 'N8391 Sand Point Road', ...place },
        { type: 'Mailing', street: 'P.O. Box 40', ...place },
      ]);
      expect(text).toContain('**Addresses**\n\n- **Physical:** N8391 Sand Point Road');
    });

    it('activities and links bring what is tagged and published', async () => {
      const { area, text } = await getOne(PICTURED_ROCKS, { include: ['activities', 'links'] });
      expect(area.activities).toHaveLength(12);
      expect(area.activities).toContainEqual({ activity_id: '107', name: 'DIVING' });
      expect(area.links).toEqual([
        {
          title: 'Pictured Rocks National Lakeshore Official Website',
          url: 'https://www.nps.gov/piro/',
          type: 'Official Web Site',
        },
        {
          title: 'Pictured Rocks National Lakeshore Map',
          url: 'https://www.nps.gov/piro/planyourvisit/maps.htm',
          type: 'Map',
        },
      ]);
      expect(text).toContain('DIVING (107)');
    });

    it.each(Object.keys(SECTION_FIELDS) as Section[])('come alone: %s', async (section) => {
      const { area } = await getOne(PICTURED_ROCKS, { include: [section] });
      const optional = Object.values(SECTION_FIELDS).flat();
      expect(optional.filter((field) => field in area).sort()).toEqual(SECTION_FIELDS[section]);
    });

    it('come back empty, not absent, when there is nothing in them', async () => {
      const { area, text } = await getOne(GRAND_STAIRCASE, {
        include: ['contact', 'activities', 'links'],
      });
      expect(area).toMatchObject({ addresses: [], activities: [], links: [] });
      const facts = factsOf(records(text)[0] ?? '');
      expect(facts).toMatchObject({
        Addresses: 'none published',
        Activities: 'none published',
        Links: 'none published',
      });
    });
  });

  it.each<[filter: string, input: Input, expected: string[]]>([
    ['agency, by alias', { agency: 'usbr' }, ['130']],
    ['agency, by name', { agency: 'Bureau of Land Management' }, [MOAB, GRAND_STAIRCASE]],
    ['state, by code', { state: 'mi' }, [PICTURED_ROCKS]],
    ['activity, by ID', { activity: '107' }, [PICTURED_ROCKS]],
    ['activity, by name', { activity: 'climbing', agency: 'BLM' }, [MOAB]],
    ['query, in the name', { query: 'pomona' }, [POMONA_LAKE]],
    // `Paddling` is only among the keywords of these four.
    ['query, in keywords', { query: 'paddling' }, [CANYONLANDS, '2818', PICTURED_ROCKS, YOSEMITE]],
    ['query, in the description', { query: 'dinosaur' }, [MOAB, GRAND_STAIRCASE]],
    ['query, abbreviated', { query: 'inyo nf' }, [INYO]],
    ['query, every word', { query: 'dinosaur mecca' }, [MOAB]],
    ['area_ids', { area_ids: [INYO, YOSEMITE] }, [INYO, YOSEMITE]],
    ['every filter at once', { query: 'moab', state: 'UT', agency: 'BLM', activity: '14' }, [MOAB]],
  ])('filters by %s', async (_filter, input, expected) => {
    expect(await sortedIds(input)).toEqual([...expected].sort());
  });

  it('orders a search by relevance, a name before a description', async () => {
    // Three are called a lake. Pictured Rocks only speaks of lakes, and by name it would come second.
    const { data } = await find({ query: 'lake' });
    expect(data.sorted_by).toBe('relevance');
    const found = data.areas.map(({ area_id }) => area_id);
    expect(found.slice(0, 3).sort()).toEqual(['130', POMONA_LAKE, '450']);
    expect(found.slice(3)).toEqual([PICTURED_ROCKS]);
  });

  it('reports the filters as they ran', async () => {
    const { data, text } = await find({
      query: 'moab',
      near: IN_MOAB,
      state: 'utah',
      agency: 'blm',
      activity: 'hiking',
      area_ids: [MOAB],
    });
    expect(data.areas).toHaveLength(1);
    expect(data.applied_filters).toEqual({
      query: 'moab',
      near: { ...IN_MOAB, radius_miles: 50 },
      state: 'UT',
      agency: 'BLM',
      activity: 'HIKING',
      area_ids: [MOAB],
    });
    expect(text).toContain('activity = HIKING');
  });

  it('reads blank text and empty lists as unset', async () => {
    const { data } = await find({
      query: ' ',
      area_ids: ['', ' '],
      state: '',
      agency: '',
      activity: '',
      include: [],
    });
    expect(data).toMatchObject({ total: 19, not_found: [], applied_filters: {} });
  });

  describe('near', () => {
    it('measures to the centre point, nearest first, and says so', async () => {
      const { data } = await find({ near: IN_MOAB });
      expect(data.areas.map((area) => [area.area_id, area.distance_miles])).toEqual([
        [MOAB, 0.9],
        [CANYONLANDS, 28.9],
      ]);
      expect(data.sorted_by).toBe('distance');
      expect(data.notice).toContain(CENTRE_POINT_NOTICE);
      expect(await noticeOf({ state: 'UT' })).not.toContain('centre point');
      expect(await ids({ near: { ...IN_MOAB, radius_miles: 28.8 } })).toEqual([MOAB]);
    });

    it('gives the radius that reaches the nearest match, and it does', async () => {
      const search = (radius_miles: number): Input => ({
        near: { ...IN_MOAB, radius_miles },
        agency: 'FS',
      });
      const notice = await noticeOf(search(50));
      expect(notice).toContain(
        'nearest area is "Grand Mesa, Uncompahgre and Gunnison National Forest" at 112.9 miles',
      );
      const radius = Number(/near\.radius_miles: (\d+) reaches it/.exec(notice)?.[1]);
      expect(await ids(search(radius))).toEqual(['1052']);
      expect(await ids(search(radius - 1))).toEqual([]);
    });
  });

  describe('area_ids', () => {
    it('come back with the ones no area has, one and many, and the call named finds an ID', async () => {
      const { data, text } = await find({ area_ids: [YOSEMITE, 'nope', ` ${YOSEMITE} `] });
      expect(data).toMatchObject({ total: 1, not_found: ['nope'] });
      expect(data.areas[0]?.name).toBe('Yosemite National Park');
      expect(data.notice).toContain('No area has the ID nope; search with query to find its ID.');
      expect(text).toContain('**Not found:** nope');
      expect(await noticeOf({ area_ids: ['nope', 'gone'] })).toMatch(
        /^No area has the ID nope or gone;/,
      );
      expect(await ids({ query: 'yosemite' })).toEqual([YOSEMITE]);
    });

    it('that all miss aren’t explained twice', async () => {
      const { data } = await find({ area_ids: ['nope'], state: 'UT' });
      expect(data).toMatchObject({ areas: [], total: 0, not_found: ['nope'] });
      expect(data.notice).not.toContain('No area matched');
    });

    it('don’t take a facility’s ID for an area’s', async () => {
      expect((await find({ area_ids: ['232147'] })).data.not_found).toEqual(['232147']);
    });

    it('may be numbers', async () => {
      expect(await ids({ area_ids: [273] as unknown as string[] })).toEqual([POMONA_LAKE]);
    });

    it('are all read up to fifty', async () => {
      const fifty = Array.from({ length: 50 }, (_, i) => `x${i}`);
      const { data, text } = await find({ area_ids: [...fifty, 'x7', ''] });
      expect(data.not_found).toEqual(fifty);
      expect(data).not.toHaveProperty('unread_area_ids');
      expect(text).not.toContain('Unread area IDs');
      expect(data.notice).not.toContain('were read');
    });

    it('are read up to the fiftieth, and the rest named for another call', async () => {
      const unknown = Array.from({ length: 49 }, (_, i) => `x${i}`);
      const { data, text } = await find({ area_ids: [...unknown, YOSEMITE, INYO, 'x49'] });
      expect(data.areas.map(({ area_id }) => area_id)).toEqual([YOSEMITE]);
      expect(data.not_found).toEqual(unknown);
      expect(data.applied_filters).toEqual({ area_ids: [...unknown, YOSEMITE] });
      expect(data.unread_area_ids).toEqual([INYO, 'x49']);
      expect(data.notice).toContain(
        `The first 50 of 52 area_ids were read. Pass the other 2 in another call: ${INYO}, x49.`,
      );
      expect(text).toContain(`**Unread area IDs:** ${INYO}, x49`);
      expect(await ids({ area_ids: [INYO, 'x49'] })).toEqual([INYO]);
    });
  });

  it('names the filter to drop, the IDs only when nothing else helps', async () => {
    const input: Input = { area_ids: [YOSEMITE], state: 'UT' };
    expect(await noticeOf(input)).toContain('No area matched. Without state, 1 matches.');
    expect(await ids({ area_ids: [YOSEMITE] })).toEqual([YOSEMITE]);
    const elsewhere: Input = { state: 'UT', agency: 'BLM' };
    expect(await noticeOf({ ...elsewhere, area_ids: [YOSEMITE] })).toContain(
      'No area matched. Without area_ids, 2 match.',
    );
    expect(await ids(elsewhere)).toHaveLength(2);
    expect(await noticeOf({ query: 'dinosaur lakeshore' })).toContain(
      'Alone, "dinosaur" matches 2 areas and "lakeshore" matches 1.',
    );
  });

  it('walks every page once and says so past the end, one and many', async () => {
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data } = await find({ limit: 6, offset });
      seen.push(...data.areas.map(({ area_id }) => area_id));
      offset = data.next_offset;
    }
    expect(seen).toHaveLength(19);
    expect(new Set(seen).size).toBe(19);
    const whole = (await find({ limit: 19 })).data;
    expect(whole.areas).toHaveLength(19);
    expect(whole).not.toHaveProperty('next_offset');
    const past = (await find({ offset: 19 })).data;
    expect(past).toMatchObject({ areas: [], total: 19 });
    expect(past.notice).toContain('Offset 19 is past the end: 19 areas match.');
    expect(await noticeOf({ query: 'pomona', offset: 1 })).toContain(
      'Offset 1 is past the end: 1 area matches.',
    );
  });

  describe('errors', () => {
    it.each<[reason: string, input: Input, message: string]>([
      ['unknown_state', { state: 'Utha' }, 'Close matches: Utah (UT).'],
      ['unknown_agency', { agency: 'Park Servise' }, '"National Park Service" (NPS)'],
      ['unknown_activity', { activity: 'kayakking' }, '"KAYAKING" (100007)'],
    ])('carry %s and its recovery', async (reason, input, message) => {
      const failure = await fail(findAreasTool, input);
      const recovery = recoveryOf(findAreasTool, reason);
      expect(failure.data).toMatchObject({ reason, recovery: { hint: recovery } });
      expect(failure.message).toContain(message);
      expect(failure.text).toContain(recovery);
    });

    it('recover as they say', async () => {
      for (const state of ['UT', 'Utah']) expect(await ids({ state })).toHaveLength(4);
      const listed = async (topic: 'activities' | 'agencies', filter: string) =>
        (await call(listReferenceTool, { topic, filter })).data.entries;
      const [reclamation] = await listed('agencies', 'reclamation');
      expect(reclamation?.value).toBe('BOR');
      expect(await ids({ agency: reclamation?.value })).toEqual(['130']);
      const [diving] = await listed('activities', 'diving');
      expect(diving).toMatchObject({ value: '107', label: 'DIVING' });
      for (const activity of [diving?.value, diving?.label]) {
        expect(await ids({ activity })).toEqual([PICTURED_ROCKS]);
      }
    });

    it.each<[what: string, input: unknown, field: string]>([
      ['an unknown section', { include: ['fees'] }, 'include'],
      ['a limit of 0', { limit: 0 }, 'limit'],
      ['a negative offset', { offset: -1 }, 'offset'],
      ['a radius of 0', { near: { ...IN_MOAB, radius_miles: 0 } }, 'radius_miles'],
    ])('refuse %s, by name', async (_what, input, field) => {
      const { code, message } = await fail(findAreasTool, input);
      expect(code).toBe(-32602);
      expect(message).toContain(field);
    });
  });

  /** What the facility finder counts in an area, by kind. */
  async function countWithFinder(areaId: string) {
    const { data } = await call(findFacilitiesTool, { area_id: areaId, limit: 100 });
    const counts: Record<string, number> = {};
    for (const { kind } of data.facilities) counts[kind] = (counts[kind] ?? 0) + 1;
    return counts;
  }

  it('counts everything while no page list has been read', async () => {
    const { area } = await getOne(YOSEMITE);
    expect(area.facility_counts).toEqual({ campground: 1, permit: 1, timed_entry: 1 });
    expect(area).not.toHaveProperty('listed');
    expect(await countWithFinder(YOSEMITE)).toEqual(area.facility_counts);
    const { data } = await call(findCampgroundsTool, { area_id: YOSEMITE });
    expect(data.campgrounds.map(({ facility_id }) => facility_id)).toEqual(['232447']);
  });

  // Last, since they change the page lists the suite serves.
  describe('page lists', () => {
    it('leave facilities without a page out of the counts, as the facility finder does', async () => {
      publishPages(directory.mirrorDir, REAL_PAGES);
      const { data } = await find();
      expect(data).toMatchObject({ total: 19, sitemap_date: '2026-12-22' });
      const counts = new Map(data.areas.map((area) => [area.area_id, area.facility_counts]));
      // Yosemite loses its ticketed entry, Inyo the old Whitney permit, and Grand Staircase a day pass.
      expect(counts.get(YOSEMITE)).toEqual({ campground: 1, permit: 1 });
      expect(counts.get(INYO)).toEqual({});
      expect(counts.get(GRAND_STAIRCASE)).toEqual({});
      expect(counts.get(OKANOGAN_WENATCHEE)).toEqual({ campground: 2, permit: 2 });
      // Big Creek has no page either, but nobody can book it.
      expect(counts.get(CARIBOU_TARGHEE)).toEqual({ campground: 2 });
      for (const [areaId, count] of counts) expect(await countWithFinder(areaId)).toEqual(count);
    });

    it('put none where an area has nothing to count', async () => {
      const { text } = await getOne(INYO);
      expect(factsOf(records(text)[0] ?? '')).toMatchObject({ Facilities: 'none' });
    });

    it('take the link from an area without a page, and never hide it', async () => {
      const gateways = REAL_PAGES['/recarea/sitemap1.xml.gz'] ?? [];
      publishPages(directory.mirrorDir, {
        ...REAL_PAGES,
        '/recarea/sitemap1.xml.gz': gateways.filter((path) => path !== `/gateways/${INYO}`),
      });
      const { data } = await find();
      expect(data.total).toBe(19);
      const inyo = data.areas.find(({ area_id }) => area_id === INYO);
      expect(inyo).toMatchObject({ listed: false });
      expect(inyo).not.toHaveProperty('page_url');
      const others = data.areas.filter(({ area_id }) => area_id !== INYO);
      for (const { area_id, listed, page_url } of others) {
        expect([listed, page_url]).toEqual([
          true,
          `https://www.recreation.gov/gateways/${area_id}`,
        ]);
      }
    });
  });
});

describe('recreation_find_areas over made-up areas', () => {
  const MARKUP = String.raw`Fork | *Dry* \ [x](https://example.org) <b>`;
  const area = (RecAreaID: string, RecAreaName: string, fields: Record<string, string> = {}) => ({
    RecAreaID,
    RecAreaName,
    RecAreaLatitude: '0',
    RecAreaLongitude: '0',
    Enabled: 'true',
    ...fields,
  });
  useDirectory({
    RecAreas: appendRows([
      area('markup', MARKUP, {
        StayLimit: '14 *days* | 7',
        RecAreaUseFeeDescription: '<p>$5 <b>cash</b></p>',
        RecAreaEmail: 'someone@gmail.com',
      }),
      area('upright', 'Upright Columns'),
      area('nameless', ''),
      area('second', 'Second Unplaced', { Keywords: 'upright' }),
      area('blank', 'Blank', {
        RecAreaDescription: '<p>N/A</p>',
        RecAreaDirections: 'None',
        RecAreaUseFeeDescription: 'N/A',
        StayLimit: 'n/a',
      }),
      ...Array.from({ length: 501 }, (_, i) =>
        area(`a${String(500 - i).padStart(3, '0')}`, 'Zz Twin'),
      ),
    ]),
    Facilities: appendRows(
      ['Permit', 'Venue Reservations', 'Venue Reservations'].map((type, i) => ({
        FacilityID: `upright-${i}`,
        FacilityName: type,
        FacilityTypeDescription: type,
        ParentRecAreaID: 'upright',
        FacilityLatitude: '0',
        FacilityLongitude: '0',
        Reservable: 'true',
        Enabled: 'true',
      })),
    ),
    // Every row of the export has the state and the ZIP the other way round.
    RecAreaAddresses: appendRows([
      {
        RecAreaAddressID: 'made-up',
        RecAreaID: 'upright',
        RecAreaAddressType: 'Physical',
        City: 'Portland',
        PostalCode: '97204',
        AddressStateCode: 'OR',
        AddressCountryCode: 'USA',
      },
    ]),
  });

  it('omit an unstated record date even with fee text', async () => {
    const { area, text } = await getOne('markup', { include: ['description'] });
    expect(area).toHaveProperty('fees');
    expect(area).not.toHaveProperty('last_updated');
    expect(text).not.toContain('Last updated');
  });

  it('read an address whose state and ZIP are in their own columns', async () => {
    const { area: upright } = await getOne('upright', { include: ['contact'] });
    expect(upright).toMatchObject({
      states: ['OR'],
      state_source: 'address',
      addresses: [
        { type: 'Physical', city: 'Portland', state: 'OR', postal_code: '97204', country: 'USA' },
      ],
    });
    expect(await ids({ state: 'OR' })).toEqual(['upright']);
  });

  it('come after every named area when they have no name', async () => {
    const { data } = await find({ offset: 500, limit: 500 });
    expect(data.areas.at(-1)).toMatchObject({ area_id: 'nameless', name: '(unnamed)' });
    expect(data.areas.at(-2)?.name).toBe('Zz Twin');
  });

  it('count facilities by kind, the most common first', async () => {
    const { area: upright, text } = await getOne('upright');
    expect(upright.facility_counts).toEqual({ permit: 1, venue: 2 });
    expect(factsOf(records(text)[0] ?? '')).toMatchObject({ Facilities: 'venue 2, permit 1' });
  });

  it('keep text that looks like Markdown on both surfaces, and an unknown state unknown', async () => {
    const { area: fork, text } = await getOne('markup', { include: ['description', 'contact'] });
    expect(fork).toMatchObject({
      name: MARKUP,
      states: [],
      facility_counts: {},
      stay_limit: '14 *days* | 7',
      fees: '$5 **cash**',
      email_withheld: true,
    });
    for (const field of ['state_source', 'agency', 'latitude', 'longitude', 'email']) {
      expect(fork).not.toHaveProperty(field);
    }
    expect(text).toContain(String.raw`### Fork \| \*Dry\* \\ \[x\](https://example.org) \<b>`);
    expect(text).toContain(String.raw`**Stay limit:** 14 \*days\* \| 7`);
    expect(text).toContain('**States:** unknown');
    expect(text).toContain('**Fees**\n\n> $5 **cash**');
    expect(text).not.toContain('gmail');
  });

  it('read a typed-out N/A or None as nothing published', async () => {
    const { area: blank } = await getOne('blank', { include: ['description'] });
    for (const field of ['directions', 'fees', 'stay_limit']) {
      expect(blank).not.toHaveProperty(field);
    }
  });

  it('read an N/A inside a paragraph as nothing published', async () => {
    const { area: blank } = await getOne('blank', { include: ['description'] });
    expect(blank).not.toHaveProperty('description');
  });

  it('are counted when near can’t place them, one and many', async () => {
    const input: Input = { near: { latitude: 38, longitude: -110 } };
    expect(await noticeOf({ ...input, query: 'columns' })).toContain(
      "1 area that passes the other filters has no published location, so near can't place it.",
    );
    expect(await noticeOf({ ...input, query: 'upright' })).toContain(
      "2 areas that pass the other filters have no published location, so near can't place them.",
    );
  });

  it('come 500 at the cap in ID order, and above it with word that the limit was lowered', async () => {
    const atCap = (await find({ query: 'twin', limit: 500 })).data;
    expect(atCap.areas).toHaveLength(500);
    expect(atCap.areas[0]?.area_id).toBe('a000');
    expect(atCap).toMatchObject({ total: 501, next_offset: 500 });
    expect(atCap.notice).not.toContain('lowered');
    const above = (await find({ query: 'twin', limit: 501 })).data;
    expect(above.areas).toHaveLength(500);
    expect(above.notice).toContain('The limit of 501 was lowered to 500');
  });
});

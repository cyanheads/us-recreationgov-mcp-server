/**
 * @fileoverview Tests for `recreation_find_facilities` over the fixture directory
 * and `more-records/`. Expected records were picked from the published CSV rows,
 * and pages from the sitemaps of 2026-12-22. Every successful call also checks
 * `content[]` against `structuredContent`; see `harness.ts`.
 * @module tests/tools/find-facilities.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it, vi } from 'vitest';
import { findFacilitiesTool } from '@/mcp-server/tools/definitions/find-facilities.tool.js';
import {
  addCampgrounds,
  call,
  factsOf,
  fail,
  NOW,
  plain,
  publishPages,
  records,
  recoveryOf,
  useDirectory,
} from './harness.js';
import { REAL_PAGES, withMoreRecords } from './more-records.js';

type Input = z.input<typeof findFacilitiesTool.input>;

const find = (input: Input = {}) => call(findFacilitiesTool, input);
const ids = async (input: Input) =>
  (await find({ limit: 100, ...input })).data.facilities.map(({ facility_id }) => facility_id);
const sortedIds = async (input: Input) => (await ids(input)).sort();
const noticeOf = async (input: Input) => (await find(input)).data.notice ?? '';

const LEAVENWORTH = { latitude: 47.5962, longitude: -120.6615 };
const COCONINO_TREES = '0761fcb1-ebb8-11ea-895c-7e0f799b6940';
const LOCK_8 = '22e27bba-f6a1-11ea-ab86-ea94e31cc891';
const YOSEMITE_ENTRY = '10086745';
const OLD_WHITNEY = '233260';
const CALF_CREEK = 'AP22173';

describe('recreation_find_facilities', () => {
  const directory = useDirectory(withMoreRecords());

  it('lists every facility by name in any case', async () => {
    const { data } = await find({ limit: 4 });
    expect(data.facilities.map(({ name }) => name)).toEqual([
      '(OLD) Mt. Whitney (OLD)',
      'Big Creek Group Campground',
      'BLANCHARD SPRINGS CAVERNS',
      'Boundary Waters Canoe Area Wilderness (Reservations)',
    ]);
    expect(data).toMatchObject({
      total: 32,
      next_offset: 4,
      hidden_unlisted: 0,
      sorted_by: 'name',
      applied_filters: {},
      bookings_fiscal_year: 2025,
      attribution: 'Data Source: Recreation.gov, https://www.recreation.gov',
      data_as_of: '2026-12-21',
    });
  });

  it('carries one row’s published values under their own labels', async () => {
    const { data, text } = await find({ query: 'boundary waters canoe' });
    expect(data.facilities).toEqual([
      {
        facility_id: '233396',
        name: 'Boundary Waters Canoe Area Wilderness (Reservations)',
        kind: 'permit',
        raw_type: 'Permit',
        agency: 'FS',
        area: { area_id: '1085', name: 'Superior National Forest' },
        states: ['MN'],
        state_source: 'coordinates',
        latitude: 48.033889,
        longitude: -90.992778,
        reservable: true,
        booking_url: 'https://www.recreation.gov/permits/233396',
        entry_count: 3,
        tour_count: 0,
        bookings_fy: 44_394,
      },
    ]);
    expect(factsOf(records(text)[0] ?? '')).toMatchObject({
      Kind: 'permit',
      'RIDB type': 'Permit',
      'Entry points': '3',
      Tours: '0',
      'Facility ID': '233396',
      Agency: 'FS',
      Area: 'Superior National Forest (1085)',
      States: 'MN',
      'State source': 'coordinates',
      Latitude: '48.033889',
      Longitude: '-90.992778',
      Reservable: 'yes',
      'Bookings in the fiscal year': '44394',
    });
  });

  it('finds a facility by the name of one of its tours or permit entries', async () => {
    const found = async (query: string) =>
      (await find({ query })).data.facilities.map(({ facility_id }) => facility_id);
    // Neither name is in the facility's own text.
    expect(await found('Violet City Lantern')).toEqual(['234640']);
    expect(await found('Eightmile Caroline Zone')).toEqual(['233273']);
  });

  it('answers the design’s lottery example in relevance order', async () => {
    const { data } = await find({ query: 'Enchantments lottery', kinds: ['permit'] });
    expect(
      data.facilities.map((row) => [row.facility_id, row.name, row.entry_count, row.bookings_fy]),
    ).toEqual([
      ['445863', 'Enchantment Permit Area Daily Lottery', 0, 54],
      ['233273', 'Enchantment Permit Area Advanced Lottery', 5, 4_456],
    ]);
    expect(data).toMatchObject({ total: 2, sorted_by: 'relevance' });
  });

  it.each<[kind: string, rawType: string, expected: string[]]>([
    ['permit', 'Permit', [OLD_WHITNEY, '233273', '233396', '234652', '251982', '445863']],
    ['timed_entry', 'Timed Entry', [YOSEMITE_ENTRY, '10086910']],
    ['ticket', 'Ticket Facility', ['233266', '234640', '234787']],
    ['day_pass', 'Activity Pass', [LOCK_8, CALF_CREEK]],
    ['tree_permit', 'Tree Permit', [COCONINO_TREES]],
    ['venue', 'Venue Reservations', ['VR1400193']],
    ['visitor_center', 'Visitor Center', ['10166920']],
  ])('reads RIDB’s type name as kind %s', async (kind, rawType, expected) => {
    const { data } = await find({ kinds: [kind] });
    expect(data.facilities.map(({ facility_id }) => facility_id).sort()).toEqual(expected);
    for (const row of data.facilities) expect(row).toMatchObject({ kind, raw_type: rawType });
  });

  it('keeps the type name of what has no kind of its own', async () => {
    const { data } = await find({ kinds: ['other'] });
    expect(data.facilities.map((row) => [row.facility_id, row.kind, row.raw_type])).toEqual([
      ['210635', 'other', 'Cemetery and Memorial'],
      ['256494', 'other', 'Facility'],
    ]);
    // Outside every state, with a foreign address and no parent.
    expect(data.facilities[0]).toMatchObject({ states: [], latitude: 48.8719 });
    expect(data.facilities[0]).not.toHaveProperty('state_source');
    expect(data.facilities[0]).not.toHaveProperty('area');
    // Neither swapping nor negating repairs its pair, so it stays as published.
    expect(data.facilities[1]).toMatchObject({
      states: ['CO'],
      state_source: 'address',
      latitude: -73.073,
      longitude: 38.858,
    });
    expect(data.facilities[1]).not.toHaveProperty('coordinates_source');
  });

  it.each<[filter: string, input: Input, expected: string[]]>([
    ['kinds, any of them', { kinds: ['venue', 'tree_permit'] }, [COCONINO_TREES, 'VR1400193']],
    [
      'kinds as a person writes them',
      { kinds: ['Timed-Entry', ' Day Pass '] },
      [YOSEMITE_ENTRY, '10086910', LOCK_8, CALF_CREEK],
    ],
    ['one kind outside a list', { kinds: 'venue' }, ['VR1400193']],
    ['state, by code', { state: 'az' }, [COCONINO_TREES, '10000330', '232147']],
    ['state, by name', { state: ' new  mexico ' }, []],
    // McCoy Creek's three addresses name Wyoming, and its point is in Idaho.
    ['state, by point before address', { state: 'Wyoming' }, ['238992']],
    ['state, from the parent area', { state: 'CO' }, ['10086910', '234787', '256494']],
    ['agency, by alias', { agency: 'coe' }, ['10004589', '233552']],
    ['agency, by name', { agency: 'U.S. Army Corps of Engineers' }, ['10004589', '233552']],
    ['agency, from the parent area', { agency: 'blm', kinds: ['venue'] }, ['VR1400193']],
    ['area_id', { area_id: '16822' }, ['10314707', '10404057', '233273', '445863']],
    [
      'activity, by name',
      { activity: 'hiking' },
      ['10000330', '10060971', '10207636', '232147', '256494', '258617'],
    ],
    ['activity, by ID', { activity: '8' }, ['210635', '258617']],
    ['query, in keywords', { query: 'mammoth cavern' }, ['234640']],
    ['query, in the area’s name', { query: 'coconino', kinds: ['campground'] }, ['232147']],
    ['query, abbreviated', { query: 'mount whitney' }, [OLD_WHITNEY]],
    [
      'every filter at once',
      { query: 'permit', state: 'CA', agency: 'NPS', area_id: '2991', kinds: ['permit'] },
      ['234652'],
    ],
  ])('filters by %s', async (_filter, input, expected) => {
    expect(await sortedIds(input)).toEqual([...expected].sort());
  });

  it('reads blank text and empty lists as unset', async () => {
    const { data } = await find({
      query: '  ',
      kinds: [],
      state: '',
      agency: ' ',
      area_id: '',
      activity: '',
    });
    expect(data).toMatchObject({ total: 32, applied_filters: {} });
    expect(await ids({ kinds: ['', 'venue'] })).toEqual(['VR1400193']);
  });

  it('reports the filters as they ran', async () => {
    const { data, text } = await find({
      near: LEAVENWORTH,
      state: 'washington',
      agency: 'usfs',
      kinds: ['Permit'],
      include_unlisted: true,
    });
    expect(data.applied_filters).toEqual({
      near: { ...LEAVENWORTH, radius_miles: 50 },
      state: 'WA',
      agency: 'FS',
      kinds: ['permit'],
      include_unlisted: true,
    });
    expect(text).toContain(
      '**Filters:** near = latitude 47.5962, longitude -120.6615, radius_miles 50; state = WA; agency = FS; kinds = permit; include_unlisted = yes',
    );
  });

  it('sorts by distance, ties by ID, and cuts at the radius', async () => {
    // Both Enchantment permits publish one point, 9.558 miles away.
    const near = (radius_miles: number): Input => ({ near: { ...LEAVENWORTH, radius_miles } });
    const { data } = await find(near(9.56));
    expect(data.facilities.map((row) => [row.facility_id, row.distance_miles])).toEqual([
      ['233273', 9.6],
      ['445863', 9.6],
    ]);
    expect(data.sorted_by).toBe('distance');
    expect(await ids(near(9.55))).toEqual([]);
  });

  describe('order: most_booked', () => {
    it('ranks one kind by its counts, records without one last', async () => {
      const { data, text } = await find({ kinds: ['permit'], order: 'most_booked' });
      expect(data.facilities.map((row) => [row.facility_id, row.bookings_fy])).toEqual([
        ['233396', 44_394],
        ['234652', 13_931],
        ['233273', 4_456],
        ['445863', 54],
        [OLD_WHITNEY, undefined],
        ['251982', undefined],
      ]);
      expect(data).toMatchObject({
        sorted_by: 'bookings_fy',
        bookings_fiscal_year: 2025,
        applied_filters: { kinds: ['permit'] },
      });
      expect(plain(text)).toMatch(/Sorted by\W+bookings_fy/);
    });

    it('breaks ties on the ID as text, over every page', async () => {
      const seen: string[] = [];
      let offset: number | undefined = 0;
      while (offset !== undefined) {
        const { data } = await find({ order: 'most_booked', limit: 7, offset });
        seen.push(...data.facilities.map(({ facility_id }) => facility_id));
        offset = data.next_offset;
      }
      expect(seen).toHaveLength(32);
      expect(seen.slice(0, 3)).toEqual(['10086910', YOSEMITE_ENTRY, '234640']);
      // Both have one booking; the nine after them have no count.
      expect(seen.slice(-11)).toEqual([
        '10314707',
        CALF_CREEK,
        ...['10000330', '10166920', '10404057', '210635', OLD_WHITNEY],
        ...['238992', '239049', '251982', '256494'],
      ]);
    });

    it('leaves near and query to decide what matches', async () => {
      const near = { ...LEAVENWORTH, radius_miles: 9.56 };
      const { data } = await find({ near, query: 'Enchantments lottery', order: 'most_booked' });
      expect(data.facilities.map((row) => [row.facility_id, row.distance_miles])).toEqual([
        ['233273', 9.6],
        ['445863', 9.6],
      ]);
      expect(await ids({ query: 'Enchantments lottery', order: 'most_booked' })).toEqual([
        '233273',
        '445863',
      ]);
      expect(await ids({ query: 'Enchantments lottery', order: '' as never })).toEqual([
        '445863',
        '233273',
      ]);
    });
  });

  it('counts the records near can’t place, one and many', async () => {
    // 238992, 10086745, 10086910, and 10404057 publish 0,0, and no site of theirs has a point.
    expect(await noticeOf({ near: LEAVENWORTH })).toContain(
      "4 records that pass the other filters have no published location, so near can't place them.",
    );
    expect(await noticeOf({ near: LEAVENWORTH, state: 'ID' })).toContain(
      "1 record that passes the other filters has no published location, so near can't place it.",
    );
    expect(await noticeOf({ near: LEAVENWORTH, kinds: ['permit'] })).not.toContain('location');
  });

  it('walks every page once and says so past the end', async () => {
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data } = await find({ limit: 9, offset });
      seen.push(...data.facilities.map(({ facility_id }) => facility_id));
      offset = data.next_offset;
    }
    expect(seen).toHaveLength(32);
    expect(new Set(seen).size).toBe(32);

    const whole = (await find({ kinds: ['permit'], limit: 6 })).data;
    expect(whole.facilities).toHaveLength(6);
    expect(whole).not.toHaveProperty('next_offset');
    const past = (await find({ kinds: ['venue'], offset: 1 })).data;
    expect(past).toMatchObject({ facilities: [], total: 1 });
    expect(past).not.toHaveProperty('next_offset');
    expect(past.notice).toContain('Offset 1 is past the end: 1 record matches.');
  });

  it('names the filter to drop, and dropping it works', async () => {
    const input: Input = { kinds: ['permit'], state: 'KY', query: 'mammoth' };
    const { data } = await find(input);
    expect(data).toMatchObject({ facilities: [], total: 0 });
    expect(data.notice).toContain('No record matched. Without kinds, 1 matches.');
    // Wilderness Road's description names the cave too.
    expect(data.notice).toContain('Alone, "mammoth" matches 2 records.');
    const { kinds: _, ...without } = input;
    expect(await ids(without)).toEqual(['234640']);
  });

  it('keeps the words, though more would match without them', async () => {
    // A campground's name under the wrong kind. Dropping query would list all six permits.
    const { data } = await find({ kinds: ['permit'], query: 'pigr' });
    expect(data.notice).toContain('No record matched. Without kinds, 1 matches.');
    expect(await ids({ query: 'pigr' })).toEqual(['232147']);
    // Nobody wrote this down, so the words are what to give up.
    expect(await noticeOf({ kinds: ['permit'], query: 'submarine' })).toContain(
      'No record matched. Without query, 6 match. Alone, "submarine" matches 0 records.',
    );
  });

  it('says when no single filter is to blame', async () => {
    expect(await noticeOf({ kinds: ['venue'], state: 'KY', agency: 'BOR' })).toContain(
      'No record matched. Dropping any one filter still leaves none.',
    );
  });

  it('gives the radius that reaches the nearest match, and it does', async () => {
    const search = (radius_miles: number): Input => ({
      kinds: ['tree_permit'],
      near: { ...LEAVENWORTH, radius_miles },
    });
    const radius = Number(
      /near\.radius_miles: (\d+) reaches it/.exec(await noticeOf(search(10)))?.[1],
    );
    expect(await ids(search(radius))).toEqual([COCONINO_TREES]);
    expect(await ids(search(radius - 1))).toEqual([]);
  });

  it('says no radius helps when nothing has a point', async () => {
    expect(await noticeOf({ near: LEAVENWORTH, query: 'yosemite ticketed' })).toContain(
      'No wider radius finds one that passes the other filters.',
    );
  });

  it('says an unknown area_id is unknown', async () => {
    expect(await noticeOf({ area_id: '999999' })).toContain(
      'No area has the ID 999999; area_id values come from recreation_find_areas.',
    );
  });

  it.each([
    ['") OR ("', 'or'],
    ['enchant* NOT daily', 'enchant not daily'],
    ['name:venue ^moab', 'name:venue moab'],
    ["Mt. Whitney's \u{0} NEAR(", "whitney's mount near"],
  ])('reads %j as words, never as syntax', async (hostile, words) => {
    expect(await ids({ query: hostile })).toEqual(await ids({ query: words }));
  });

  it('finds a word whatever punctuation surrounds it, and none without letters', async () => {
    expect(await ids({ query: '"(enchantment*)" AND^ -daily' })).toEqual(['445863']);
    const { data } = await find({ query: '"*( ^ -' });
    expect(data.total).toBe(32);
    expect(data.applied_filters).not.toHaveProperty('query');
    expect(data.notice).toContain('holds no letters or digits');
  });

  it.each<[reason: string, input: Input, message: string]>([
    ['unknown_state', { state: 'Utha' }, 'Close matches: Utah (UT).'],
    ['unknown_agency', { agency: 'Park Servise' }, '"National Park Service" (NPS)'],
    ['unknown_activity', { activity: 'kayakking' }, '"KAYAKING" (100007)'],
  ])('fails with %s and its recovery', async (reason, input, message) => {
    const failure = await fail(findFacilitiesTool, input);
    const recovery = recoveryOf(findFacilitiesTool, reason);
    expect(failure.data).toMatchObject({ reason, recovery: { hint: recovery } });
    expect(failure.message).toContain(message);
    expect(failure.text).toContain(recovery);
  });

  it.each<[what: string, input: unknown, field: string]>([
    ['an unknown kind', { kinds: ['trailhead'] }, 'kinds'],
    ['a limit of 0', { limit: 0 }, 'limit'],
    ['a fractional limit', { limit: 2.5 }, 'limit'],
    ['a negative offset', { offset: -1 }, 'offset'],
    ['a latitude off the globe', { near: { latitude: 91, longitude: 0 } }, 'latitude'],
    ['a radius of 0', { near: { ...LEAVENWORTH, radius_miles: 0 } }, 'radius_miles'],
  ])('refuses %s, by name', async (_what, input, field) => {
    const { code, message } = await fail(findFacilitiesTool, input);
    expect(code).toBe(-32602);
    expect(message).toContain(field);
  });

  // Last, since they change the page lists the suite serves.
  describe('page lists', () => {
    it('hide nothing while one is missing, and mark what they hold', async () => {
      const { '/permit/sitemap1.xml.gz': _, ...read } = REAL_PAGES;
      publishPages(directory.mirrorDir, read, { unread: ['/permit/sitemap1.xml.gz'] });
      const { data } = await find({ limit: 100 });
      expect(data).toMatchObject({ total: 32, hidden_unlisted: 0, sitemap_date: '2026-12-22' });
      expect(data.notice).toContain('page list is incomplete (12 of 13 files read)');
      const listed = Object.fromEntries(
        data.facilities.map((row) => [row.facility_id, row.listed]),
      );
      expect(listed).toMatchObject({ VR1400193: true, [COCONINO_TREES]: true });
      for (const id of ['233273', OLD_WHITNEY, CALF_CREEK]) expect(listed[id]).toBeUndefined();
    });

    it('hide the reservable records without a page once all are read', async () => {
      publishPages(directory.mirrorDir, REAL_PAGES);
      const { data } = await find({ limit: 100 });
      expect(data).toMatchObject({ total: 29, hidden_unlisted: 3 });
      expect(data.notice).toBe(
        '3 unlisted records match: "(OLD) Mt. Whitney (OLD)", "Calf Creek Day Use", and "Yosemite National Park Ticketed Entry". They have no page today; repeat with include_unlisted: true.',
      );
      const bigCreek = data.facilities.find(({ facility_id }) => facility_id === '238992');
      expect(bigCreek).toMatchObject({ reservable: false, listed: false });
      expect(bigCreek).not.toHaveProperty('booking_url');
    });

    it('lead a search that found only hidden ones, and the call they name finds it', async () => {
      const input: Input = { query: 'yosemite', kinds: ['timed_entry'] };
      const { data } = await find(input);
      expect(data).toMatchObject({ facilities: [], total: 0, hidden_unlisted: 1 });
      expect(data.notice).toMatch(
        /^1 unlisted record matches: "Yosemite National Park Ticketed Entry"\. It has no page today; repeat with include_unlisted: true\./,
      );
      expect(data.notice).not.toContain('No record matched.');
      expect(data.notice).toContain('Alone,');
      const all = (await find({ ...input, include_unlisted: true })).data;
      expect(all).toMatchObject({ total: 1, hidden_unlisted: 0 });
      expect(all.facilities[0]).toMatchObject({
        facility_id: YOSEMITE_ENTRY,
        listed: false,
        state_source: 'address',
      });
      expect(all.facilities[0]).not.toHaveProperty('booking_url');
    });

    it('name three of the hidden and count the rest', async () => {
      publishPages(directory.mirrorDir, { ...REAL_PAGES, '/permit/sitemap1.xml.gz': [] });
      expect(await noticeOf({ kinds: ['permit'] })).toContain(
        '6 unlisted records match, including "(OLD) Mt. Whitney (OLD)", "Boundary Waters Canoe Area Wilderness (Reservations)", and "Enchantment Permit Area Advanced Lottery".',
      );
    });

    it('say when the directory is over 7 days old', async () => {
      publishPages(directory.mirrorDir, REAL_PAGES);
      vi.setSystemTime(new Date('2027-01-05T00:00:00Z'));
      expect(await noticeOf({ kinds: ['venue'] })).toBe(
        'This directory is 15 days old, so recent changes may be missing.',
      );
      vi.setSystemTime(NOW);
      expect((await find({ kinds: ['venue'] })).data).not.toHaveProperty('notice');
    });
  });
});

describe('recreation_find_facilities past the most rows one call returns', () => {
  const MARKUP = String.raw`Fox | *Den* \ [x](https://example.org) <b>`;
  useDirectory(
    addCampgrounds([
      { id: 'markup', name: MARKUP, type: 'Venue Reservations' },
      { id: 'lines', name: 'Two\nLines', type: 'Venue Reservations' },
      ...Array.from({ length: 501 }, (_, i) => ({
        id: `v${String(500 - i).padStart(3, '0')}`,
        name: 'Zz Twin',
        type: 'Day Hut',
      })),
    ]),
  );

  it('returns 500 at the cap, and above it says the limit was lowered', async () => {
    const atCap = (await find({ kinds: ['other'], query: 'twin', limit: 500 })).data;
    expect(atCap.facilities).toHaveLength(500);
    expect(atCap.facilities[0]).toMatchObject({ facility_id: 'v000', raw_type: 'Day Hut' });
    expect(atCap).toMatchObject({ total: 501, next_offset: 500 });
    expect(atCap.notice).not.toContain('lowered');
    const above = (await find({ kinds: ['other'], query: 'twin', limit: 501 })).data;
    expect(above.facilities).toHaveLength(500);
    expect(above.notice).toContain('The limit of 501 was lowered to 500');
  });

  it('keeps a name that looks like Markdown, and one with a line break', async () => {
    const { data, text } = await find({ kinds: ['venue'] });
    expect(data.facilities.map(({ name }) => name)).toEqual([MARKUP, 'Two\nLines']);
    expect(text).toContain(String.raw`### Fox \| \*Den\* \\ \[x\](https://example.org) \<b>`);
    expect(text).toMatch(/^### Two Lines$/m);
  });
});

/**
 * @fileoverview Tests for `recreation_find_campgrounds` over the fixture
 * directory. Expected counts were taken from the published CSV rows. Every
 * successful call also checks `content[]` against `structuredContent`; see
 * `harness.ts`.
 * @module tests/tools/find-campgrounds.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findCampgroundsTool } from '@/mcp-server/tools/definitions/find-campgrounds.tool.js';
import {
  addCampgrounds,
  call,
  factsOf,
  fail,
  NOW,
  PAGES,
  plain,
  publishPages,
  records,
  recoveryOf,
  useDirectory,
} from './harness.js';

type Input = z.input<typeof findCampgroundsTool.input>;

const find = (input: Input = {}) => call(findCampgroundsTool, input);

/** Matching sites by facility ID, in the order returned. */
async function matches(input: Input): Promise<Record<string, number>> {
  const { campgrounds } = (await find(input)).data;
  return Object.fromEntries(campgrounds.map((row) => [row.facility_id, row.matching_sites]));
}
const ids = async (input: Input) =>
  (await find(input)).data.campgrounds.map(({ facility_id }) => facility_id);

const KNOXVILLE = { latitude: 35.96, longitude: -83.92 };
const FLAGSTAFF = { latitude: 35.1983, longitude: -111.6513 };
const TRAILER_30 = { type: 'trailer', length_ft: 30 } as const;

describe('recreation_find_campgrounds', () => {
  const directory = useDirectory();

  it('counts only confirmed sites for a party, and keeps unknown tent fits separate', async () => {
    const query = 'needles';
    const input = {
      query,
      party_size: 11,
      min_people: 30,
      rig: { type: 'tent' as const, length_ft: 18 },
    };
    expect((await find(input)).data.total).toBe(0);
    const { data } = await find({ ...input, include_unknown_fit: true });
    expect(data.applied_filters).toMatchObject({ party_size: 11, min_people: 30 });
    expect(data.campgrounds).toMatchObject([
      { facility_id: '10060971', matching_sites: 0, unknown_fit_sites: 1 },
    ]);
    expect(await matches({ query, party_size: 11 })).toEqual({ '10060971': 3 });
    const tooSmall = await find({ query, party_size: 10 });
    expect(tooSmall.data.total).toBe(0);
    expect(tooSmall.data.notice).toContain('recorded for a party of 10');
  });

  it('lists every campground but the day-use one, by name in any case', async () => {
    const { data } = await find();
    expect(data.campgrounds.map(({ name, site_count }) => [name, site_count])).toEqual([
      ['Big Creek Group Campground', 0],
      ['Canyonlands National Park Needles District GROUP Campsites', 3],
      ['COURT SHERIFF CAMPGROUND', 3],
      ['Elizabeth Furnace', 1],
      ['Long Meadow', 1],
      ['Look Rock Campground', 68],
      ['McCoy Creek Campground', 0],
      ['MICHIGAN VALLEY', 4],
      ['PINEGROVE', 46],
      ['Upper Pines Campground', 3],
      ['Wilderness Road Campground', 45],
    ]);
    expect(data).toMatchObject({ total: 11, hidden_unlisted: 0, sorted_by: 'name' });
    expect(data).not.toHaveProperty('unknown_fit_campgrounds');
    expect(data).not.toHaveProperty('next_offset');
  });

  it('carries one row’s published values under their own labels', async () => {
    const { data, text } = await find({
      state: 'aRiZoNa',
      rig: { type: 'fifth_wheel', length_ft: 38 },
    });
    expect(data.campgrounds).toEqual([
      expect.objectContaining({
        facility_id: '232147',
        name: 'PINEGROVE',
        agency: 'FS',
        area: { area_id: '1092', name: 'Coconino National Forest Recreation' },
        states: ['AZ'],
        state_source: 'coordinates',
        latitude: 35.03,
        longitude: -111.463333,
        reservable: true,
        site_count: 46,
        matching_sites: 44,
        unknown_fit_sites: 0,
        site_types: { standard: 46 },
        electric_sites: 0,
        longest_matching_limit_ft: 42,
      }),
    ]);
    expect(data.applied_filters).toMatchObject({ state: 'AZ', usage: 'overnight' });
    expect(factsOf(records(text)[0] ?? '')).toMatchObject({
      'Facility ID': '232147',
      Agency: 'FS',
      States: 'AZ',
      Reservable: 'yes',
      Sites: '46',
      Matching: '44',
      'Unknown fit': '0',
      'By type': 'standard 46',
      Electric: '0',
      'Longest matching limit (ft)': '42',
    });
  });

  it('leaves out the electric sites of a campground whose sites RIDB doesn’t publish', async () => {
    const { data, text } = await find({ query: 'big creek' });
    expect(data.campgrounds[0]).toMatchObject({ facility_id: '238992', site_count: 0 });
    expect(data.campgrounds[0]).not.toHaveProperty('electric_sites');
    expect(factsOf(records(text)[0] ?? '')).not.toHaveProperty('Electric');
    // Published, and none of them electric.
    const { campgrounds } = (await find({ query: 'long meadow' })).data;
    expect(campgrounds[0]).toMatchObject({ site_count: 1, electric_sites: 0 });
  });

  it.each<[filter: string, input: Input, expected: Record<string, number>]>([
    ['hookups', { hookups: ['electric'] }, { '10207636': 10, '233552': 2, '258617': 43 }],
    ['two hookups', { hookups: ['electric', 'water'] }, { '10207636': 10, '233552': 2 }],
    ['min_amps', { min_amps: 50 }, { '10207636': 10, '233552': 2, '258617': 43 }],
    ['min_people', { min_people: 50 }, { '10060971': 1, '233552': 1 }],
    [
      'site_types, with what a group site also is',
      { site_types: ['Tent Only' as 'tent_only'] },
      { '10060971': 1, '250001': 1, '10207636': 5, '232447': 1, '258617': 1 },
    ],
    [
      'accessible',
      { accessible: true },
      { '10158475': 1, '10207636': 1, '232147': 16, '258617': 2 },
    ],
    [
      'accessible: false',
      { accessible: false },
      {
        '10060971': 3,
        '10207636': 67,
        '10314707': 1,
        '232147': 30,
        '232447': 3,
        '233552': 4,
        '250001': 3,
        '258617': 43,
      },
    ],
    [
      'pets_allowed',
      { pets_allowed: true },
      {
        '10060971': 3,
        '10158475': 1,
        '10207636': 61,
        '232147': 46,
        '232447': 3,
        '233552': 4,
        '250001': 3,
        '258617': 45,
      },
    ],
    ['pets_allowed: false', { pets_allowed: false }, {}],
    // The two without site records stay, since usage alone can't rule them out.
    ['usage', { usage: 'day' }, { '10004589': 2, '233552': 1, '238992': 0, '239049': 0 }],
    [
      'rig',
      { rig: TRAILER_30 },
      { '10158475': 1, '10207636': 2, '233552': 3, '232147': 45, '258617': 12 },
    ],
    ['rig and hookups', { rig: TRAILER_30, hookups: ['electric'] }, { '233552': 2, '258617': 12 }],
    [
      'rig, hitched, and hookups',
      { rig: { ...TRAILER_30, combined_length_ft: 50 }, hookups: ['electric'] },
      { '233552': 2, '258617': 2 },
    ],
    ['agency, by alias', { agency: 'uSfS', rig: TRAILER_30 }, { '10158475': 1, '232147': 45 }],
    ['activity, by name', { activity: 'water sports' }, { '250001': 3 }],
    ['activity, by ID', { activity: '25' }, { '250001': 3 }],
    ['area_id', { area_id: '16822' }, { '10314707': 1 }],
    [
      'reservable',
      { reservable: true },
      {
        '10060971': 3,
        '10158475': 1,
        '10207636': 68,
        '10314707': 1,
        '232147': 46,
        '232447': 3,
        '233552': 4,
        '250001': 3,
        '258617': 45,
      },
    ],
    ['reservable: false', { reservable: false }, { '238992': 0, '239049': 0 }],
    ['query', { query: 'pigr' }, { '232147': 46 }],
  ])('filters by %s', async (_filter, input, expected) => {
    expect(await matches(input)).toEqual(expected);
  });

  it('sorts by distance and cuts at the radius', async () => {
    // Look Rock is 22.342 miles away and Wilderness Road 47.319.
    const near = (radius_miles?: number) => ({
      near: { ...KNOXVILLE, ...(radius_miles !== undefined && { radius_miles }) },
    });
    const { data } = await find(near());
    expect(data.campgrounds.map((row) => [row.facility_id, row.distance_miles])).toEqual([
      ['10207636', 22.3],
      ['258617', 47.3],
    ]);
    expect(data.sorted_by).toBe('distance');
    expect(data.notice).toContain(
      '1 campground that passes the other filters has no published location',
    );
    expect(await ids(near(22.35))).toEqual(['10207636']);
    expect(await ids(near(22.34))).toEqual([]);
  });

  describe('order: most_booked', () => {
    /** Counts of the packaged fiscal year. Big Creek and McCoy Creek have none. */
    const RANKED = [
      ['232447', 48_340],
      ['258617', 4_603],
      ['10207636', 1_770],
      ['250001', 1_704],
      ['232147', 1_512],
      ['233552', 1_454],
      ['10060971', 189],
      ['10158475', 8],
      ['10314707', 1],
      ['238992', undefined],
      ['239049', undefined],
    ];
    const ranked = ({ data }: Awaited<ReturnType<typeof find>>) =>
      data.campgrounds.map((row) => [row.facility_id, row.bookings_fy]);

    it('puts the most bookings first and records without a count last, by ID', async () => {
      const { data, text } = await find({ order: 'most_booked' });
      expect(ranked({ data, text })).toEqual(RANKED);
      expect(data).toMatchObject({ sorted_by: 'bookings_fy', bookings_fiscal_year: 2025 });
      expect(data.applied_filters).toEqual({ usage: 'overnight' });
      expect(plain(text)).toMatch(/Sorted by\W+bookings_fy/);
    });

    it('keeps one order over every page, past the end included', async () => {
      const seen: unknown[] = [];
      let offset: number | undefined = 0;
      while (offset !== undefined) {
        const page = await find({ order: 'most_booked', limit: 2, offset });
        seen.push(...ranked(page));
        offset = page.data.next_offset;
      }
      expect(seen).toEqual(RANKED);
      const past = (await find({ order: 'most_booked', offset: 11 })).data;
      expect(past).toMatchObject({ campgrounds: [], total: 11, sorted_by: 'bookings_fy' });
      expect(past.notice).toContain('Offset 11 is past the end: 11 campgrounds match.');
    });

    it('leaves near and query to decide what matches', async () => {
      const near = { near: KNOXVILLE };
      const byDistance = await find(near);
      expect(ranked(byDistance).map(([id]) => id)).toEqual(['10207636', '258617']);
      const { data } = await find({ ...near, order: 'most_booked' });
      expect(data.campgrounds.map((row) => [row.facility_id, row.distance_miles])).toEqual([
        ['258617', 47.3],
        ['10207636', 22.3],
      ]);
      expect(data).toMatchObject({ total: 2, sorted_by: 'bookings_fy' });
      expect(data.notice).toBe(byDistance.data.notice);

      // Six name a creek somewhere. By relevance the two named after one lead, and neither has a count.
      const found = await find({ query: 'creek', order: 'most_booked' });
      expect(ranked(found).map(([id]) => id)).toEqual([
        ...['258617', '10207636', '233552', '10158475'],
        ...['238992', '239049'],
      ]);
      expect(await ids({ ...near, query: 'creek', order: 'most_booked' })).toEqual([
        '258617',
        '10207636',
      ]);
      expect((await ids({ query: 'creek' })).slice(0, 2).sort()).toEqual(['238992', '239049']);
    });

    it('ranks what the site filters leave', async () => {
      const rows = await find({ order: 'most_booked', rig: TRAILER_30 });
      const matching = await ids({ rig: TRAILER_30 });
      expect(matching).toHaveLength(5);
      expect(ranked(rows)).toEqual(RANKED.filter(([id]) => matching.includes(id as string)));
      expect(rows.data.applied_filters).not.toHaveProperty('order');
    });

    it('is read in any spelling, unset when blank, and refused when unknown', async () => {
      for (const order of ['Most Booked', ' most-booked ']) {
        expect((await find({ order } as never)).data.sorted_by).toBe('bookings_fy');
      }
      const unset = await find();
      for (const order of ['', '  ', null]) {
        expect((await find({ order } as never)).data).toEqual(unset.data);
      }
      const { data, message } = await fail(findCampgroundsTool, { order: 'cheapest' });
      expect(data.reason).toBe('invalid_arguments');
      expect(message).toContain('order');
      expect(message).toContain('most_booked');
    });
  });

  it('counts campgrounds whose fit is unknown, and returns them when asked', async () => {
    const { data } = await find({ rig: TRAILER_30 });
    expect(data).toMatchObject({ total: 5, unknown_fit_campgrounds: 2 });
    expect(data.notice).toContain("2 more campgrounds have sites whose fit RIDB doesn't settle.");
    expect(data.notice).toContain('Matches are for the trailer alone.');
    const all = await find({ rig: TRAILER_30, include_unknown_fit: true });
    expect(all.data.total).toBe(7);
    expect(all.data.campgrounds).toContainEqual(
      expect.objectContaining({ facility_id: '250001', matching_sites: 0, unknown_fit_sites: 2 }),
    );
  });

  it('ranks a word in the name above one in the keywords, and that above the description', async () => {
    const { data } = await find({ query: 'creek' });
    expect(data.sorted_by).toBe('relevance');
    const found = data.campgrounds.map(({ facility_id }) => facility_id);
    expect(found.slice(0, 2).sort()).toEqual(['238992', '239049']);
    expect(found).toContain('10207636');
    expect((await ids({ query: 'lake' }))[0]).toBe('233552');
  });

  describe('notices', () => {
    const noticeOf = async (input: Input) => (await find(input)).data.notice ?? '';
    const MOTORHOME_110 = { type: 'motorhome', length_ft: 110 } as const;

    it.each<[count: string, input: Input, sentence: string | undefined]>([
      ['none', { query: 'michigan', accessible: true, usage: 'day' }, undefined],
      ['one', { area_id: '2739', accessible: true }, '1 matching site is marked accessible'],
      ['many', { accessible: true }, '8 matching sites are marked accessible'],
      ['not when unmarked sites are wanted', { accessible: false }, undefined],
    ])('count the sites marked accessible only by the flag: %s', async (_n, input, sentence) => {
      const { data } = await find(input);
      expect(data.total).toBeGreaterThan(0);
      if (sentence) expect(data.notice).toContain(sentence);
      else expect(data.notice).not.toContain('only by a flag');
    });

    it.each<[count: string, input: Input, sentence: string | undefined]>([
      ['none', { query: 'pigr', min_people: 6 }, undefined],
      ['one', { query: 'long meadow', min_people: 6 }, '1 site by min_people'],
      ['one', { query: 'long meadow', party_size: 6 }, '1 site by party_size'],
      ['many', { min_people: 6 }, '4 sites by min_people'],
      ['many, pets', { pets_allowed: true }, '8 sites by pets_allowed'],
      // The 10 matches and the sites that say they have no water leave 37 that don't say.
      ['many, hookups', { hookups: ['water'] }, '37 sites by hookups'],
      // Four sites state neither, so dropping one filter wouldn't bring them back.
      [
        'one filter each, and both',
        { min_people: 6, pets_allowed: true },
        '4 sites by pets_allowed and 4 sites by more than one filter',
      ],
      [
        'nothing but silence on both',
        { query: 'long meadow', min_people: 6, pets_allowed: true },
        '1 site by more than one filter',
      ],
      [
        'silence on both beside a rig that is ruled out',
        { min_people: 6, pets_allowed: true, rig: { type: 'trailer', length_ft: 200 } },
        undefined,
      ],
      ['with a rig, only sites it is confirmed for', { min_people: 6, rig: TRAILER_30 }, undefined],
      [
        'with a rig, unsettled ones once they are wanted',
        { min_people: 6, rig: TRAILER_30, include_unknown_fit: true },
        '4 sites by min_people',
      ],
    ])('count the sites that don’t state a value: %s', async (_n, input, sentence) => {
      const notice = await noticeOf(input);
      const start = "Otherwise matching sites left out because RIDB doesn't state the value: ";
      if (sentence) expect(notice).toContain(`${start}${sentence}.`);
      else expect(notice).not.toContain('Otherwise matching');
    });

    it.each<[count: string, input: Input, sentence: string | undefined]>([
      ['none', { query: 'pigr', min_people: 6 }, undefined],
      [
        'one',
        { query: 'big creek', min_people: 6 },
        '1 campground in scope publishes no site records, so site filters leave it out.',
      ],
      [
        'many',
        { min_people: 6 },
        '2 campgrounds in scope publish no site records, so site filters leave them out.',
      ],
      ['not without a site filter', {}, undefined],
    ])('count the campgrounds without site records: %s', async (_n, input, sentence) => {
      const notice = await noticeOf(input);
      if (sentence) expect(notice).toContain(sentence);
      else expect(notice).not.toContain('no site records');
    });

    it.each<[count: string, input: Input, sentence: string | undefined]>([
      ['none', { query: 'pigr', rig: TRAILER_30 }, undefined],
      [
        'one beside matches',
        { rig: { type: 'motorhome', length_ft: 30 } },
        "1 more campground has sites whose fit RIDB doesn't settle. Repeat with include_unknown_fit: true to see it.",
      ],
      [
        'one alone',
        { area_id: '2739', rig: TRAILER_30, hookups: ['electric'] },
        "1 campground has sites whose fit RIDB doesn't settle. Repeat with include_unknown_fit: true to see it.",
      ],
      [
        'many beside matches',
        { rig: TRAILER_30 },
        "2 more campgrounds have sites whose fit RIDB doesn't settle. Repeat with include_unknown_fit: true to see them.",
      ],
      ['not once they are asked for', { rig: TRAILER_30, include_unknown_fit: true }, undefined],
    ])('count the campgrounds with only unknown fit: %s', async (_n, input, sentence) => {
      const notice = await noticeOf(input);
      if (sentence) expect(notice).toContain(sentence);
      else expect(notice).not.toContain("doesn't settle");
    });

    it('warn that a match is for the trailer alone only when it is', async () => {
      const alone = 'Matches are for the trailer alone.';
      expect(await noticeOf({ query: 'pigr', rig: TRAILER_30 })).toContain(alone);
      for (const rig of [
        { ...TRAILER_30, combined_length_ft: 42 },
        { type: 'motorhome', length_ft: 30 },
        { type: 'trailer', length_ft: 60 },
      ] as const) {
        expect(await noticeOf({ query: 'pigr', rig })).not.toContain(alone);
      }
    });

    it.each<[count: string, input: Input, sentence: string | undefined]>([
      ['none', { area_id: '2739', hookups: ['sewer'] }, undefined],
      [
        'one',
        { min_people: 101 },
        'Only overnight sites were searched; with usage: any, 1 campground matches.',
      ],
      [
        'many',
        { site_types: ['day_use'] },
        'Only overnight sites were searched; with usage: any, 2 campgrounds match.',
      ],
      [
        'many, from day use',
        { usage: 'day', min_amps: 50 },
        'Only day-use sites were searched; with usage: any, 3 campgrounds match.',
      ],
    ])('count what sites of the other usage would add: %s', async (_n, input, sentence) => {
      const { data } = await find(input);
      expect(data.total).toBe(0);
      if (!sentence) {
        expect(data.notice).not.toContain('usage: any');
        return;
      }
      expect(data.notice).toContain(sentence);
      const { total } = (await find({ ...input, usage: 'any' })).data;
      expect(sentence).toContain(`usage: any, ${total} campground`);
    });

    it.each<[what: string, input: Input, sentences: string]>([
      [
        'one in reach',
        { query: 'pigr', hookups: ['sewer'] },
        'No campground matched. 1 with overnight sites passes the query filter, and it has no site recorded with sewer hookups. Without hookups, 1 matches.',
      ],
      [
        'several filters passed',
        { state: 'AZ', agency: 'FS', min_people: 9 },
        'No campground matched. 1 with overnight sites passes the state and agency filters, and it has no site recorded for 9 people or more. Without min_people, 1 matches.',
      ],
      [
        'no filter to blame alone',
        { hookups: ['sewer'], min_people: 200 },
        'No campground matched. 9 with overnight sites were searched, and none has a site recorded with sewer hookups. Dropping any one filter still leaves none.',
      ],
      [
        'filters met by different sites',
        { area_id: '2739', site_types: ['tent_only'], hookups: ['electric'] },
        '1 with overnight sites passes the area_id filter, and it has no site that meets every site filter at once.',
      ],
      [
        'a rig nothing admits',
        { query: 'pigr', rig: MOTORHOME_110 },
        'it has no site confirmed for a 110 ft motorhome. Without rig, 1 matches.',
      ],
      [
        'a length read with a vowel',
        { query: 'pigr', rig: { type: 'motorhome', length_ft: 80 } },
        'it has no site confirmed for an 80 ft motorhome. Without rig, 1 matches.',
      ],
      [
        'amps below the highest there are',
        { query: 'pigr', min_amps: 30 },
        'it has no site recorded with 30-amp service or more. Without min_amps, 1 matches.',
      ],
      [
        'pets',
        { query: 'long meadow', pets_allowed: true },
        'it has no site that says pets are allowed. Without pets_allowed, 1 matches.',
      ],
      [
        'pets that must not be',
        { query: 'pigr', pets_allowed: false },
        'it has no site that says pets are not allowed. Without pets_allowed, 1 matches.',
      ],
      [
        'kinds of site',
        { query: 'pigr', site_types: ['cabin', 'yurt'] },
        'it has no site of type cabin or yurt. Without site_types, 1 matches.',
      ],
      [
        'a way into the site',
        { query: 'pigr', driveway_entry: ['parallel'] },
        'it has no site recorded with a parallel driveway. Without driveway_entry, 1 matches.',
      ],
      [
        'water',
        { query: 'pigr', water_proximity: ['oceanfront', 'springs'] },
        'it has no site recorded as oceanfront or springs. Without water_proximity, 1 matches.',
      ],
      [
        'an accessible mark',
        { area_id: '2991', accessible: true },
        'it has no site marked accessible.',
      ],
      [
        'no accessible mark',
        { query: 'elizabeth furnace', accessible: false },
        'it has no site without an accessible mark. Without accessible, 1 matches.',
      ],
    ])('explain an empty answer: %s', async (_what, input, sentences) => {
      const { data } = await find(input);
      expect(data.total).toBe(0);
      expect(data.notice).toContain(sentences);
    });

    it.each<Input>([
      { query: 'pigr', hookups: ['electric'] },
      { state: 'AZ', min_people: 9 },
      { min_amps: 50, accessible: true, min_people: 9 },
      { min_amps: 50, site_types: ['cabin'] },
      { agency: 'FS', rig: TRAILER_30, hookups: ['electric'] },
      { rig: MOTORHOME_110, min_people: 50 },
    ])('promise as many as come back without the filter they name: %j', async (input) => {
      const { data } = await find(input);
      expect(data.total).toBe(0);
      const [, filter = '', count] = /Without (\w+), (\d+) match/.exec(data.notice ?? '') ?? [];
      expect(Object.keys(input)).toContain(filter);
      const { [filter as keyof Input]: _, ...without } = input;
      expect((await find(without)).data.total).toBe(Number(count));
    });

    // The count leaves out campgrounds without site records, which come back with the last site filter gone.
    it('promise as many when the only site filter goes', async () => {
      const input: Input = { hookups: ['sewer'] };
      const [, count] = /Without hookups, (\d+) match/.exec(await noticeOf(input)) ?? [];
      expect((await find({})).data.total).toBe(Number(count));
    });

    it('says how many match past the end, one or many', async () => {
      expect(await noticeOf({ query: 'pigr', offset: 1 })).toContain(
        'Offset 1 is past the end: 1 campground matches.',
      );
      expect(await noticeOf({ offset: 11 })).toContain(
        'Offset 11 is past the end: 11 campgrounds match.',
      );
    });

    it('says when no area has the ID', async () => {
      expect(await noticeOf({ area_id: 'nope' })).toContain(
        'No area has the ID nope; area_id values come from recreation_find_areas.',
      );
      expect(await noticeOf({ area_id: '16822' })).not.toContain('No area has the ID');
    });
  });

  it('names the filter to drop and the radius that reaches one, and both hold', async () => {
    const input: Input = {
      near: { ...FLAGSTAFF, radius_miles: 60 },
      rig: { type: 'fifth_wheel', length_ft: 38 },
      min_amps: 50,
    };
    const { data } = await find(input);
    expect(data).toMatchObject({ campgrounds: [], total: 0 });
    expect(data.notice).toContain('it has no site recorded with 50-amp service.');
    expect(data.notice).toContain(
      'Without min_amps, 1 matches; the nearest is "PINEGROVE" at 15.8 miles.',
    );
    expect(data.notice).toContain('near.radius_miles: 920 reaches it.');
    const { min_amps: _, ...without } = input;
    expect(await ids(without)).toEqual(['232147']);
    expect(await ids({ ...input, near: { ...FLAGSTAFF, radius_miles: 920 } })).toEqual(['233552']);
    expect(await ids({ ...input, near: { ...FLAGSTAFF, radius_miles: 919 } })).toEqual([]);
  });

  it('walks every page once and says so past the end', async () => {
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data } = await find({ limit: 4, offset });
      seen.push(...data.campgrounds.map(({ facility_id }) => facility_id));
      offset = data.next_offset;
    }
    expect(seen).toHaveLength(11);
    expect(new Set(seen).size).toBe(11);
    const past = (await find({ rig: TRAILER_30, offset: 5 })).data;
    expect(past).toMatchObject({ campgrounds: [], total: 5 });
    expect(past).not.toHaveProperty('next_offset');
    expect(past.notice).toContain('Offset 5 is past the end: 5 campgrounds match.');
  });

  it.each([
    ['"', '*', '() - ^'],
    ['NEAR(', 'near', 'NEAR("near", 5)'.slice(0, 5)],
    ['") OR ("', 'or', 'OR'],
    ['pigr*', 'pigr', '"PIGR'],
  ])('reads %s as %s', async (hostile, words, other) => {
    const expected = await ids({ query: words });
    expect(expected.length).toBeGreaterThan(0);
    expect(await ids({ query: hostile })).toEqual(expected);
    expect(await ids({ query: other })).toEqual(expected);
  });

  it('leaves out a query without a letter or digit, and says so', async () => {
    const { data } = await find({ query: '"*( ^ -' });
    expect(data.total).toBe(11);
    expect(data.notice).toContain('holds no letters or digits');
    expect(data.applied_filters).not.toHaveProperty('query');
  });

  it.each([
    ['a column filter', 'name:pinegrove'],
    ['one word 33 times', 'zebra '.repeat(33)],
    ['one word of 200 letters', 'z'.repeat(200)],
  ])('answers %s with no match', async (_what, query) => {
    expect((await find({ query })).data.total).toBe(0);
  });

  it('says what each word matches alone', async () => {
    const { data } = await find({ query: 'pigr yosemite' });
    expect(data.notice).toContain('Alone, "pigr" matches 1 campground and "yosemite" matches 1.');
  });

  it.each<[reason: string, input: unknown, message: string]>([
    ['rig_length_missing', { rig: { type: 'popup' } }, 'popup needs rig.length_ft'],
    [
      'combined_length_too_short',
      { rig: { ...TRAILER_30, combined_length_ft: 29 } },
      '(29) is shorter than rig.length_ft (30)',
    ],
    ['unknown_state', { state: 'Utha' }, 'Close matches: Utah (UT).'],
    ['unknown_agency', { agency: 'Forrest Service' }, '"USDA Forest Service" (FS)'],
    ['unknown_activity', { activity: 'kayakking' }, '"KAYAKING" (100007)'],
  ])('fails with %s and its recovery', async (reason, input, message) => {
    const failure = await fail(findCampgroundsTool, input);
    const recovery = recoveryOf(findCampgroundsTool, reason);
    expect(failure.data).toMatchObject({ reason, recovery: { hint: recovery } });
    expect(failure.message).toContain(message);
    expect(failure.text).toContain(recovery);
  });

  it('refuses an unknown key in rig and near, by name', async () => {
    for (const input of [
      { rig: { ...TRAILER_30, height_ft: 12 } },
      { near: { ...KNOXVILLE, radius_km: 9 } },
    ]) {
      const { code, message } = await fail(findCampgroundsTool, input);
      expect(code).toBe(-32602);
      expect(message).toMatch(/height_ft|radius_km/);
    }
  });

  // Last, since they change the page lists the suite serves.
  describe('page lists', () => {
    it('hide nothing before any is read, or while one is missing', async () => {
      const unread = (await find({ state: 'AZ' })).data;
      expect(unread.notice).toContain('page list is incomplete (not read yet)');
      expect(unread.campgrounds[0]).not.toHaveProperty('listed');
      expect(unread).not.toHaveProperty('sitemap_date');

      publishPages(directory.mirrorDir, { '/facility/sitemap1.xml.gz': [] }, { unread: ['/a.gz'] });
      const partial = (await find({ state: 'AZ' })).data;
      expect(partial).toMatchObject({ total: 1, hidden_unlisted: 0, sitemap_date: '2026-12-22' });
      expect(partial.campgrounds[0]).not.toHaveProperty('listed');
      expect(partial.campgrounds[0]?.booking_url).toBe(
        'https://www.recreation.gov/camping/campgrounds/232147',
      );
      expect(partial.notice).toContain('(1 of 2 files read)');
    });

    it('hide a reservable record without a page once all are read', async () => {
      const campgrounds = PAGES['/campground/sitemap1.xml.gz'];
      publishPages(directory.mirrorDir, {
        ...PAGES,
        '/campground/sitemap1.xml.gz': campgrounds.filter((path) => !path.endsWith('/232147')),
      });
      const { data } = await find();
      expect(data).toMatchObject({ total: 10, hidden_unlisted: 1 });
      expect(data.notice).toContain(
        '1 unlisted campground matches: "PINEGROVE". It has no page today',
      );
      // Not reservable, so it stays although no list has it.
      const bigCreek = data.campgrounds.find(({ facility_id }) => facility_id === '238992');
      expect(bigCreek).toMatchObject({ listed: false });
      expect(bigCreek).not.toHaveProperty('booking_url');

      const hidden = await find({ state: 'AZ' });
      expect(hidden.data).toMatchObject({ total: 0, hidden_unlisted: 1 });
      expect(hidden.data.notice).toContain('1 unlisted campground matches: "PINEGROVE"');
      expect(hidden.text).not.toContain('No campground matched.');
      const all = (await find({ state: 'AZ', include_unlisted: true })).data;
      expect(all).toMatchObject({ total: 1, hidden_unlisted: 0 });
      expect(all.campgrounds[0]).toMatchObject({ facility_id: '232147', listed: false });
    });

    it('name one hidden record, two, and three of four', async () => {
      const campgrounds = PAGES['/campground/sitemap1.xml.gz'];
      const noticeWithout = async (...hidden: string[]) => {
        publishPages(directory.mirrorDir, {
          ...PAGES,
          '/campground/sitemap1.xml.gz': campgrounds.filter(
            (path) => !hidden.some((id) => path.endsWith(`/${id}`)),
          ),
        });
        const { data } = await find();
        expect(data.hidden_unlisted).toBe(hidden.length);
        return data.notice ?? '';
      };
      expect(await noticeWithout()).not.toContain('unlisted');
      expect(await noticeWithout('232147')).toContain(
        '1 unlisted campground matches: "PINEGROVE". It has no page today; repeat with include_unlisted: true.',
      );
      expect(await noticeWithout('232147', '10314707')).toContain(
        '2 unlisted campgrounds match: "Long Meadow" and "PINEGROVE". They have no page today;',
      );
      expect(await noticeWithout('232147', '10314707', '258617', '10158475')).toContain(
        '4 unlisted campgrounds match, including "Elizabeth Furnace", "Long Meadow", and "PINEGROVE". They have no page today;',
      );
    });

    it('say when the directory is over 7 days old, and not at 7', async () => {
      const noticeAt = async (time: string) => {
        vi.setSystemTime(new Date(time));
        return (await find({ state: 'TN' })).data.notice ?? '';
      };
      expect(await noticeAt('2026-12-28T23:59:59Z')).not.toContain('days old');
      expect(await noticeAt('2026-12-29T00:00:00Z')).toContain('This directory is 8 days old');
      vi.setSystemTime(NOW);
    });
  });
});

describe('recreation_find_campgrounds past the most rows one call returns', () => {
  const MARKUP = String.raw`Fox | *Den* \ [x](https://example.org) <b>`;
  useDirectory(
    addCampgrounds([
      { id: 'markup', name: MARKUP },
      { id: 'lines', name: 'Two\nLines' },
      // Equal names and points, so only the ID orders them.
      ...Array.from({ length: 505 }, (_, i) => ({
        id: `m${String(504 - i).padStart(3, '0')}`,
        name: 'Zz Twin',
        latitude: 40,
        longitude: -100,
      })),
    ]),
  );

  it('returns 500 at the cap, and above it says the limit was lowered', async () => {
    const atCap = (await find({ limit: 500 })).data;
    expect(atCap.campgrounds).toHaveLength(500);
    expect(atCap).toMatchObject({ total: 518, next_offset: 500 });
    expect(atCap.notice).not.toContain('lowered');
    const above = (await find({ limit: 501 })).data;
    expect(above.campgrounds).toHaveLength(500);
    expect(above.notice).toContain('The limit of 501 was lowered to 500');
  });

  it('breaks ties on ID, by name, by distance, and by relevance', async () => {
    const near = { latitude: 40, longitude: -100, radius_miles: 1 };
    expect(await ids({ near, limit: 3 })).toEqual(['m000', 'm001', 'm002']);
    expect(await ids({ offset: 13, limit: 2 })).toEqual(['m000', 'm001']);
    const { data } = await find({ query: 'twin', limit: 3 });
    expect(data).toMatchObject({ sorted_by: 'relevance', total: 505 });
    expect(data.campgrounds.map((row) => row.facility_id)).toEqual(['m000', 'm001', 'm002']);
    // Nine have a count. The rest follow by ID, whatever their names.
    const booked = { order: 'most_booked' } as const;
    expect(await ids({ ...booked, offset: 9, limit: 4 })).toEqual([
      '238992',
      '239049',
      'lines',
      'm000',
    ]);
    expect(await ids({ ...booked, near, limit: 2 })).toEqual(['m000', 'm001']);
    expect(await ids({ ...booked, offset: 500, limit: 500 })).toEqual([
      ...Array.from({ length: 17 }, (_, i) => `m${488 + i}`),
      'markup',
    ]);
  });

  it('counts the campgrounds near can’t place: none, one, and many', async () => {
    const near = { latitude: 40, longitude: -100, radius_miles: 1 };
    const noticeOf = async (query?: string) => (await find({ near, query, limit: 1 })).data.notice;
    expect(await noticeOf('twin')).not.toContain('no published location');
    expect(await noticeOf('big creek')).toContain(
      "1 campground that passes the other filters has no published location, so near can't place it.",
    );
    expect(await noticeOf()).toContain(
      "3 campgrounds that pass the other filters have no published location, so near can't place them.",
    );
  });

  it('keeps a name that looks like Markdown on both surfaces', async () => {
    const { data, text } = await find({ query: 'fox' });
    expect(data.campgrounds[0]?.name).toBe(MARKUP);
    expect(text).toContain(String.raw`### Fox \| \*Den\* \\ \[x\](https://example.org) \<b>`);
  });

  it('keeps a name with a line break in its heading', async () => {
    const { data, text } = await find({ query: 'lines' });
    expect(data.campgrounds[0]?.name).toBe('Two\nLines');
    expect(text).toMatch(/^### Two Lines$/m);
  });
});

describe('with RECREATION_CLAMP_LIMITS=false', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('every tool rejects a limit above 500 and advertises the maximum', async () => {
    vi.stubEnv('RECREATION_CLAMP_LIMITS', 'false');
    vi.resetModules();
    const { allToolDefinitions } = await import('@/mcp-server/tools/definitions/index.js');
    const paged = allToolDefinitions.filter(({ input }) => 'limit' in input.shape);
    expect(paged.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        'recreation_find_campgrounds',
        'recreation_find_campsites',
        'recreation_list_reference',
      ]),
    );
    const required: Record<string, object> = {
      recreation_find_campsites: { facility_ids: ['10207636'] },
      recreation_find_permit_entries: { facility_ids: ['233273'] },
      recreation_get_booking_history: { facility_ids: ['232447'] },
      recreation_list_reference: { topic: 'agencies' },
    };
    for (const tool of paged) {
      const input = required[tool.name] ?? {};
      expect(tool.input.safeParse({ ...input, limit: 500 }).success).toBe(true);
      const { code, message } = await fail(tool, { ...input, limit: 501 });
      expect(code).toBe(-32602);
      expect(message).toContain('limit');
      expect(z.toJSONSchema(tool.input, { io: 'input' }).properties?.limit).toMatchObject({
        maximum: 500,
      });
    }
  });
});

/**
 * @fileoverview Tests for `recreation_find_tours` over the fixture directory and
 * `more-records/`: 29 tours at 4 facilities. Expected tours were picked from the
 * published CSV rows. Every successful call also checks `content[]` against
 * `structuredContent`; see `harness.ts`.
 * @module tests/tools/find-tours.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { findAreasTool } from '@/mcp-server/tools/definitions/find-areas.tool.js';
import { findFacilitiesTool } from '@/mcp-server/tools/definitions/find-facilities.tool.js';
import { findToursTool } from '@/mcp-server/tools/definitions/find-tours.tool.js';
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

type ToolInput = z.input<typeof findToursTool.input>;
/** `facility_ids` has a default, which its preprocess step hides from the type. */
type Input = Partial<ToolInput>;

const find = (input: Input) => call(findToursTool, { limit: 100, ...input } as ToolInput);
const ids = async (input: Input) => (await find(input)).data.tours.map(({ tour_id }) => tour_id);
const sortedIds = async (input: Input) => (await ids(input)).sort();
const noticeOf = async (input: Input) => (await find(input)).data.notice ?? '';

const MAMMOTH_CAVE = '234640';
const BLANCHARD_SPRINGS = '233266';
const CHIMNEY_ROCK = '234787';
const ROCKY_MOUNTAIN_ENTRY = '10086910';
const LOOK_ROCK = '10207636';
const PINEGROVE = '232147';

/** Mammoth Cave's published point. Blanchard Springs is 347.6 miles from it. */
const AT_MAMMOTH_CAVE = { latitude: 37.188333, longitude: -86.101111 };

/** In byte order, as `sort()` leaves them. */
const MODERATE = [
  ...['1012', '105', '107', '108', '109', '115', '122'],
  ...['185', '91', '92', '93', '94', '98'],
];
const EASY = ['106', '142', '2', '219', '45', '97', '99'];
const STRENUOUS = ['100', '104', '124', '95', '96'];

describe('recreation_find_tours', () => {
  const directory = useDirectory(withMoreRecords());

  it('shows a daily tour’s hours, never the one day the export kept', async () => {
    // Its row says `Sunday` under Tour Days of Week and `Daily` under the hours.
    const { data, text } = await find({ query: 'extended historic' });
    expect(data.tours.map(({ tour_id }) => tour_id)).toEqual(['1012']);
    expect(data.tours[0]?.hours_text).toBe('Daily');
    expect(data.tours[0]).not.toHaveProperty('days');
    expect(JSON.stringify(data)).not.toContain('Sunday');
    expect(text).toContain('**Hours**\n\n> Daily');
    expect(text).not.toMatch(/Sunday|\*\*Days/);
  });

  it('never passes a placeholder of 0 steps as step-free', async () => {
    const { data } = await find({ max_steps: 50 });
    // 142, 45, and 219 record no usable count, as do 1008 and 10086912, and all are marked accessible.
    expect(data.tours.map(({ steps, tour_id }) => [tour_id, steps]).sort()).toEqual([
      ['1008', undefined],
      ['10086912', undefined],
      ['106', 18],
      ['142', undefined],
      ['219', undefined],
      ['45', undefined],
      ['97', 18],
      ['99', 40],
    ]);
    // 2, 101, 109, 124, and 10086911 aren't marked; 124 crawls through a cave.
    expect(data.left_out_unrecorded).toEqual({ max_steps: 5 });
    expect(data.notice).toContain('5 tours by max_steps');
    expect(await sortedIds({ max_steps: 0 })).toEqual(['1008', '10086912', '142', '219', '45']);
  });

  it('lists every tour by name', async () => {
    const { data } = await find({ limit: 4 });
    expect(data.tours.map(({ name }) => name)).toEqual([
      'Adult Annual Pass',
      'Audio Kiva Trail  Tour',
      'Bear Lake Rd Corridor + Full Park Access',
      'Broadway Tour',
    ]);
    expect(data).toMatchObject({
      total: 29,
      next_offset: 4,
      hidden_unlisted: 0,
      left_out_unrecorded: {},
      sorted_by: 'name',
      applied_filters: {},
      attribution: 'Data Source: Recreation.gov, https://www.recreation.gov',
      data_as_of: '2026-12-21',
    });
  });

  it('carries one tour’s published values under their own labels', async () => {
    const { data, text } = await find({ query: 'frozen niagara', facility_ids: [MAMMOTH_CAVE] });
    const tour = data.tours.find(({ tour_id }) => tour_id === '106');
    expect(tour).toEqual({
      tour_id: '106',
      facility_id: MAMMOTH_CAVE,
      facility_name: 'MAMMOTH CAVE NATIONAL PARK TOURS',
      name: 'Frozen Niagara',
      type: 'Cave Tour',
      states: ['KY'],
      state_source: 'coordinates',
      latitude: 37.188333,
      longitude: -86.101111,
      duration_minutes: 75,
      effort: 'easy',
      effort_text: 'Easy',
      distance_miles: 0.25,
      steps: 18,
      accessible: false,
      hours_text: 'Daily (except for Christmas Day)',
      accessibility_text: 'Easy walking with limited stairs.',
      // The short text, then the long one, which doesn't repeat it.
      description: expect.stringMatching(
        /^Focus on formation of cave, development of dripstone and animal life\.\n\nDepart by bus and journey over the top/,
      ),
      important_information: expect.stringContaining('There are 49 optional steps'),
      amenities: 'No restrooms are available.',
      directions: 'All tours begin at the Visitor Center.',
      booking_url: 'https://www.recreation.gov/ticket/234640/ticket/106',
    });

    const record = records(text).find((found) => found.startsWith('Frozen Niagara\n')) ?? '';
    expect(factsOf(record)).toMatchObject({
      'Tour ID': '106',
      Type: 'Cave Tour',
      Facility: 'MAMMOTH CAVE NATIONAL PARK TOURS',
      'Facility ID': MAMMOTH_CAVE,
      Latitude: '37.188333',
      Longitude: '-86.101111',
      States: 'KY',
      'State source': 'coordinates',
      Minutes: '75',
      Effort: 'easy',
      'RIDB effort': 'Easy',
      'Tour distance (miles)': '0.25',
      Steps: '18',
      'Marked accessible': 'no',
    });
    for (const label of [
      'Description',
      'Accessibility',
      'Important information',
      'Hours',
      'Amenities',
      'Directions',
    ]) {
      expect(record).toContain(`\n**${label}**\n\n`);
    }
  });

  it('leaves out what a tour doesn’t record, and gives a long text that holds the short one once', async () => {
    const { data, text } = await find({ facility_ids: [ROCKY_MOUNTAIN_ENTRY, CHIMNEY_ROCK] });
    const byId = new Map(data.tours.map((tour) => [tour.tour_id, tour]));
    // The state comes from the park, since the facility has neither a point nor an address.
    expect(byId.get('10086911')).toEqual({
      tour_id: '10086911',
      facility_id: ROCKY_MOUNTAIN_ENTRY,
      facility_name: 'Rocky Mountain National Park Timed Entry',
      name: 'Bear Lake Rd Corridor + Full Park Access',
      type: 'Historic Tour',
      states: ['CO'],
      state_source: 'parent_area',
      duration_minutes: 180,
      accessible: false,
      description: '2450 - across two hour windows',
      booking_url: 'https://www.recreation.gov/timed-entry/10086910/ticket/10086911',
    });
    const record = records(text).find((found) => found.startsWith('Bear Lake')) ?? '';
    expect(record).toContain('**Tour ID:** 10086911');
    expect(record).not.toMatch(/Steps|Walk|Effort|\*\*Hours/);

    // Published as 0 miles, which is kept, and 0 steps, which isn't.
    expect(byId.get('45')).toMatchObject({ distance_miles: 0, accessible: true });
    expect(byId.get('45')).not.toHaveProperty('steps');
    expect(byId.get('45')?.description?.match(/family-oriented festival/g)).toHaveLength(1);
    // Published as 0 minutes.
    expect(byId.get('142')).toMatchObject({ effort: 'easy', distance_miles: 0.33 });
    expect(byId.get('142')).not.toHaveProperty('duration_minutes');
  });

  describe('sections', () => {
    /** Everything the tour Frozen Niagara publishes but its six texts. */
    const NIAGARA = {
      tour_id: '106',
      facility_id: MAMMOTH_CAVE,
      facility_name: 'MAMMOTH CAVE NATIONAL PARK TOURS',
      name: 'Frozen Niagara',
      type: 'Cave Tour',
      states: ['KY'],
      state_source: 'coordinates',
      latitude: 37.188333,
      longitude: -86.101111,
      duration_minutes: 75,
      effort: 'easy',
      effort_text: 'Easy',
      distance_miles: 0.25,
      steps: 18,
      accessible: false,
      booking_url: 'https://www.recreation.gov/ticket/234640/ticket/106',
    };
    const TEXTS = [
      ['description', 'description', 'Description', /^Focus on formation of cave/],
      ['accessibility', 'accessibility_text', 'Accessibility', /^Easy walking with limited stairs/],
      [
        'important_information',
        'important_information',
        'Important information',
        /There are 49 optional steps/,
      ],
      ['hours', 'hours_text', 'Hours', /^Daily \(except for Christmas Day\)$/],
      ['amenities', 'amenities', 'Amenities', /^No restrooms are available\.$/],
      ['directions', 'directions', 'Directions', /^All tours begin at the Visitor Center\.$/],
    ] as const;
    const labelsIn = (text: string) =>
      TEXTS.map(([, , label]) => label).filter((label) => text.includes(`**${label}**`));
    /** The one tour that matches. */
    const IT: Input = { facility_ids: [MAMMOTH_CAVE], query: 'frozen niagara', max_steps: 18 };
    const niagara = async (sections: unknown) => {
      const { data, text } = await find({ ...IT, sections: sections as never });
      const at = data.tours.findIndex(({ tour_id }) => tour_id === '106');
      return { data, record: `### ${records(text)[at]}`, tour: data.tours[at] };
    };

    it('basics alone lists tours by their traits, without their texts, on both surfaces', async () => {
      const { record, tour } = await niagara(['basics']);
      expect(tour).toEqual(NIAGARA);
      expect(labelsIn(record)).toEqual([]);
      expect(factsOf(record)).toMatchObject({ Minutes: '75', Steps: '18', 'RIDB effort': 'Easy' });
      const { data, text } = await find({ sections: ['basics'] });
      expect(data.total).toBe(29);
      expect(labelsIn(text)).toEqual([]);
      expect(text).not.toMatch(/^>/m);
    });

    it.each(TEXTS)('%s brings %s alone, beside the basics', async (section, field, label, text) => {
      const { record, tour } = await niagara([section]);
      expect(tour).toEqual({ ...NIAGARA, [field]: expect.stringMatching(text) });
      expect(labelsIn(record)).toEqual([label]);
    });

    it('combine in any spelling, and left blank return every text', async () => {
      const { record } = await niagara(['Basics', 'HOURS', 'important-information']);
      expect(labelsIn(record)).toEqual(['Important information', 'Hours']);
      for (const blank of [undefined, [], [''], ' ']) {
        expect(labelsIn((await niagara(blank)).record)).toHaveLength(6);
      }
    });

    it('change neither what a query searches nor what a trait filter judges', async () => {
      // 122 says headlamp in its description, and 101, 142, and others record no length.
      const { data } = await find({ query: 'headlamp', sections: ['basics'] });
      expect(data.tours.map(({ tour_id }) => tour_id)).toEqual(['122']);
      expect(data.applied_filters).toEqual({ query: 'headlamp' });
      const short = (await find({ max_minutes: 60, sections: ['hours'] })).data;
      expect(short.tours.map(({ tour_id }) => tour_id).sort()).toEqual(['1008', '108', '122']);
      expect(short.left_out_unrecorded).toEqual({ max_minutes: 2 });
    });

    it('are refused when unknown', async () => {
      const { data, message } = await fail(findToursTool, { sections: ['fees'] });
      expect(data.reason).toBe('invalid_arguments');
      expect(message).toContain('sections');
    });

    const READ = 'Read what it says about access before recommending it.';
    const REPEAT =
      'Repeat with sections accessibility, description, and important_information to read what it says about access before recommending it.';
    it.each<[sections: string[], advice: string]>([
      [['basics'], REPEAT],
      [['accessibility'], REPEAT],
      [['description', 'accessibility', 'hours'], REPEAT],
      [['description', 'accessibility', 'important_information'], READ],
      [[], READ],
    ])('with %j, send a caller only to texts it can read', async (sections, advice) => {
      const notice = await noticeOf({
        facility_ids: [MAMMOTH_CAVE],
        max_steps: 50,
        sections: sections as never,
      });
      expect(notice).toContain(`because RIDB marks it accessible. ${advice}`);
    });

    it('say the same of several tours', async () => {
      expect(await noticeOf({ max_steps: 50, sections: ['basics'] })).toContain(
        'because RIDB marks them accessible. Repeat with sections accessibility, description, and important_information to read what they say about access before recommending them.',
      );
    });
  });

  describe('trait filters', () => {
    it.each<[filter: string, input: Input, expected: string[], leftOut: Record<string, number>]>([
      ['max_minutes 60', { max_minutes: 60 }, ['1008', '108', '122'], { max_minutes: 2 }],
      [
        'max_minutes 75',
        { max_minutes: 75 },
        ['1008', '106', '107', '108', '122'],
        { max_minutes: 2 },
      ],
      ['max_distance_miles 0', { max_distance_miles: 0 }, ['45'], { max_distance_miles: 4 }],
      [
        'max_distance_miles 0.25',
        { max_distance_miles: 0.25 },
        ['106', '45', '97'],
        { max_distance_miles: 4 },
      ],
      ['effort easy', { effort: ['easy'] }, EASY, { effort: 4 }],
      ['effort moderate', { effort: ['moderate'] }, MODERATE, { effort: 4 }],
      ['effort strenuous', { effort: ['strenuous'] }, STRENUOUS, { effort: 4 }],
      [
        'any of several efforts',
        { effort: ['Easy', 'strenuous'] },
        [...EASY, ...STRENUOUS].sort(),
        { effort: 4 },
      ],
      [
        'all four together, a tour missing two values under both',
        { effort: ['easy'], max_minutes: 120, max_steps: 50, max_distance_miles: 1 },
        ['106', '219', '97'],
        { effort: 2, max_minutes: 2, max_distance_miles: 2, max_steps: 2 },
      ],
      [
        'accessible, which every tour answers',
        { accessible: true },
        ['1008', '10086912', '142', '219', '45'],
        {},
      ],
    ])('filter by %s', async (_filter, input, expected, leftOut) => {
      const { data } = await find(input);
      expect(data.tours.map(({ tour_id }) => tour_id).sort()).toEqual(expected);
      expect(data.total).toBe(expected.length);
      expect(data.left_out_unrecorded).toEqual(leftOut);
    });

    it('take in the tours not marked accessible, and no others', async () => {
      const { data } = await find({ accessible: false });
      expect(data.tours).toHaveLength(24);
      for (const { accessible } of data.tours) expect(accessible).toBe(false);
    });

    it('count what they left out in the notice and the text, one and many', async () => {
      const { data, text } = await find({
        effort: ['easy'],
        max_minutes: 120,
        max_steps: 50,
        max_distance_miles: 1,
      });
      expect(data.notice).toContain(
        "Otherwise matching tours left out because RIDB doesn't state the value: 2 tours by effort, 2 tours by max_minutes, 2 tours by max_distance_miles, and 2 tours by max_steps.",
      );
      expect(text).toContain(
        '**Left out, value not recorded:** effort 2, max_minutes 2, max_distance_miles 2, max_steps 2',
      );
      // At Blanchard Springs only the annual pass has no length.
      expect(await noticeOf({ facility_ids: [BLANCHARD_SPRINGS], max_minutes: 60 })).toContain(
        "Otherwise matching tours left out because RIDB doesn't state the value: 1 tour by max_minutes.",
      );
    });

    it('say nothing was left out when nothing was', async () => {
      const { data } = await find({ facility_ids: [MAMMOTH_CAVE], max_minutes: 60 });
      expect(data.tours.map(({ tour_id }) => tour_id)).toEqual(['108']);
      expect(data.left_out_unrecorded).toEqual({ max_minutes: 0 });
      expect(data.notice).not.toContain('left out');
    });

    it('count only tours that pass the rest', async () => {
      // 101 and 142 have no length: a pass at Blanchard Springs and a trail at Chimney Rock.
      const { data } = await find({ max_minutes: 60, tour_type: 'Historic Tour' });
      expect(data.tours.map(({ tour_id }) => tour_id)).toEqual(['1008']);
      expect(data.left_out_unrecorded).toEqual({ max_minutes: 1 });
    });
  });

  describe('the notice about tours without a step count', () => {
    it.each<[count: string, input: Input, notice: string]>([
      [
        'one',
        { facility_ids: [MAMMOTH_CAVE], max_steps: 50 },
        '"Mammoth Cave Accessible Tour" records no step count; it is included because RIDB marks it accessible. Read what it says about access before recommending it.',
      ],
      [
        'two',
        { facility_ids: [CHIMNEY_ROCK], effort: ['easy'], max_steps: 50 },
        '"Audio Kiva Trail Tour" and "Life at Chimney Rock" record no step count; they are included because RIDB marks them accessible. Read what they say about access before recommending them.',
      ],
      [
        'three',
        { facility_ids: [CHIMNEY_ROCK], max_steps: 50 },
        '"Audio Kiva Trail Tour", "Life at Chimney Rock", and "Sunrise Photo Tour" record no step count; they are included',
      ],
      [
        'more than three',
        { max_steps: 50 },
        '5 matches, including "Audio Kiva Trail Tour", "Life at Chimney Rock", and "Mammoth Cave Accessible Tour", record no step count; they are included',
      ],
    ])('names %s', async (_count, input, notice) => {
      expect(await noticeOf(input)).toContain(notice);
    });

    it('covers matches on other pages, and points to texts that are there', async () => {
      const input: Input = { facility_ids: [MAMMOTH_CAVE], max_steps: 50 };
      const { data } = await find({ ...input, limit: 1 });
      expect(data.tours[0]?.tour_id).toBe('97');
      expect(data.notice).toContain('"Mammoth Cave Accessible Tour" records no step count');
      const accessible = (await find(input)).data.tours.find(({ tour_id }) => tour_id === '219');
      expect(accessible?.accessibility_text).toMatch(/^Wheelchairs, scooters/);
      expect(accessible?.description).toContain('Using the elevator entrance');
    });

    const SUNRISE: Input = { query: 'sunrise photo', max_steps: 50 };
    it('names a tour that says nothing about access', async () => {
      const { data } = await find(SUNRISE);
      expect(data.tours.map(({ tour_id }) => tour_id)).toEqual(['1008']);
      expect(data.tours[0]).not.toHaveProperty('accessibility_text');
      expect(data.notice).toContain('"Sunrise Photo Tour" records no step count');
    });

    // 164 of the export's 193 such tours have no accessibility_text.
    it('points only to texts the tours it names have', async () => {
      expect(await noticeOf(SUNRISE)).not.toContain('accessibility_text');
    });

    it('is absent when every match has a count, and without max_steps', async () => {
      const { data } = await find({ query: 'great onyx', max_steps: 50 });
      expect(data.tours.map(({ steps }) => steps)).toEqual([40]);
      expect(data.notice).not.toContain('step count');
      expect(await noticeOf({ accessible: true })).not.toContain('step count');
    });
  });

  describe('tour_type', () => {
    it.each<[typed: string, type: string, count: number]>([
      ['Cave Tour', 'Cave Tour', 22],
      ['cave', 'Cave Tour', 22],
      ['HISTORIC-TOUR', 'Historic Tour', 6],
      [' historic ', 'Historic Tour', 6],
      ['pass', 'Pass', 1],
    ])('reads %j as %s', async (typed, type, count) => {
      const { data } = await find({ tour_type: typed });
      expect(data.tours).toHaveLength(count);
      for (const tour of data.tours) expect(tour.type).toBe(type);
      expect(data.applied_filters).toEqual({ tour_type: type });
    });

    it('lists the types when it names none, and each one works', async () => {
      const { data } = await find({ tour_type: 'Boat Tour' });
      expect(data).toMatchObject({ tours: [], total: 0 });
      expect(data.notice).toContain(
        'No tour has the type "Boat Tour"; the types are "Cave Tour", "Historic Tour", and "Pass".',
      );
      expect(data.notice).toContain('No tour matched. Without tour_type, 29 match.');
      for (const type of ['Cave Tour', 'Historic Tour', 'Pass']) {
        expect((await find({ tour_type: type })).data.total).toBeGreaterThan(0);
      }
    });
  });

  describe('place and text', () => {
    it.each<[filter: string, input: Input, expected: string[]]>([
      ['state, by code', { state: 'ar' }, ['101', '122', '124']],
      [
        'state, by name, one of them from the parent area',
        { state: 'Colorado' },
        ['1008', '10086911', '10086912', '142', '2', '45'],
      ],
      ['area_id', { area_id: '2907' }, ['10086911', '10086912']],
      ['facility_ids', { facility_ids: [BLANCHARD_SPRINGS] }, ['101', '122', '124']],
      ['query, in the name', { query: 'gothic' }, ['115']],
      ['query, in the facility’s name', { query: 'blanchard' }, ['101', '122', '124']],
      // 94 speaks of a headlamp too, but only among its rules.
      ['query, not in the rules', { query: 'headlamp' }, ['122']],
      ['query, every word', { query: 'wild blanchard' }, ['124']],
      ['query and a trait', { query: 'wild cave', max_minutes: 300 }, ['124']],
    ])('filter by %s', async (_filter, input, expected) => {
      expect(await sortedIds(input)).toEqual(expected);
    });

    it('order a search by relevance, a name before a description', async () => {
      // By name, 109 would come last of the three.
      const { data } = await find({ query: 'snowball' });
      expect(data.sorted_by).toBe('relevance');
      expect(data.tours[0]).toMatchObject({ tour_id: '109', name: 'Snowball Tour' });
      expect(data.tours.map(({ tour_id }) => tour_id).sort()).toEqual(['109', '185', '219']);
    });

    it('measure from the facility, nearest first, ties by ID', async () => {
      const near = { ...AT_MAMMOTH_CAVE, radius_miles: 348 };
      const { data } = await find({ near });
      expect(data).toMatchObject({ total: 23, sorted_by: 'distance' });
      expect(data.tours.slice(0, 3).map(({ tour_id }) => tour_id)).toEqual(['100', '1012', '104']);
      expect(data.tours[0]?.distance_from_near_miles).toBe(0);
      expect(
        data.tours.slice(-3).map((tour) => [tour.tour_id, tour.distance_from_near_miles]),
      ).toEqual([
        ['101', 347.6],
        ['122', 347.6],
        ['124', 347.6],
      ]);
      expect(await ids({ near: { ...near, radius_miles: 347 } })).toHaveLength(20);
    });

    it('count the tours near can’t place, one and many', async () => {
      // Both timed-entry tours are at a facility without a point.
      expect(await noticeOf({ near: AT_MAMMOTH_CAVE })).toContain(
        "2 tours that pass the other filters have no published location, so near can't place them.",
      );
      expect(await noticeOf({ near: AT_MAMMOTH_CAVE, accessible: true })).toContain(
        "1 tour that passes the other filters has no published location, so near can't place it.",
      );
      expect(await noticeOf({ near: AT_MAMMOTH_CAVE, state: 'KY' })).not.toContain('location');
    });

    it('give the radius that reaches the nearest match, and it does', async () => {
      const search = (radius_miles: number): Input => ({
        near: { ...AT_MAMMOTH_CAVE, radius_miles },
        tour_type: 'Pass',
      });
      const notice = await noticeOf(search(50));
      expect(notice).toContain('nearest tour is "Adult Annual Pass" at 347.6 miles');
      const radius = Number(/near\.radius_miles: (\d+) reaches it/.exec(notice)?.[1]);
      expect(await ids(search(radius))).toEqual(['101']);
      expect(await ids(search(radius - 1))).toEqual([]);
    });
  });

  it('resolves a shared ID as a tour and intersects every filter before paging', async () => {
    expect(await ids({ tour_ids: ['2'] })).toEqual(['2']);
    const input: Input = {
      tour_ids: [' 106 ', '97', '106', '', '99'],
      near: AT_MAMMOTH_CAVE,
      facility_ids: [MAMMOTH_CAVE],
      state: 'KY',
      query: 'cave',
      tour_type: 'cave',
      accessible: false,
      max_distance_miles: 0.25,
      max_minutes: 180,
      max_steps: 18,
      effort: ['easy'],
      sections: ['accessibility'],
      limit: 1,
    };
    const { data, text } = await find(input);
    expect(data).toMatchObject({
      total: 2,
      next_offset: 1,
      sorted_by: 'distance',
      applied_filters: { tour_ids: ['106', '97', '99'] },
      tours: [{ tour_id: '106', distance_miles: 0.25, distance_from_near_miles: 0 }],
    });
    expect(text).toContain('**Accessibility**');
    expect(text).not.toContain('**Description**');
    expect(data.notice).toContain('Filtered out tour IDs: 99.');
    expect(await ids({ ...input, offset: 1 })).toEqual(['97']);
    expect(await ids({ tour_ids: ['106', '10086911'], area_id: '2907' })).toEqual(['10086911']);
    expect(await noticeOf({ ...input, offset: 2 })).toContain('Offset 2 is past the end');
  });

  it('reports the filters as they ran', async () => {
    const { data, text } = await find({
      query: 'cave',
      state: 'kentucky',
      tour_type: 'cave',
      effort: ['Easy'],
      max_minutes: 120,
      max_distance_miles: 1.5,
      max_steps: 50,
      accessible: true,
      include_unlisted: true,
    });
    expect(data.tours.map(({ tour_id }) => tour_id)).toEqual(['219']);
    expect(data.applied_filters).toEqual({
      query: 'cave',
      state: 'KY',
      tour_type: 'Cave Tour',
      accessible: true,
      effort: ['easy'],
      max_minutes: 120,
      max_distance_miles: 1.5,
      max_steps: 50,
      include_unlisted: true,
    });
    expect(text).toContain('state = KY');
    expect(text).toContain('tour_type = Cave Tour');
  });

  it('reads blank text and empty lists as unset', async () => {
    const { data } = await find({
      query: ' ',
      state: '',
      area_id: '',
      facility_ids: ['', ' '],
      tour_type: '  ',
      effort: [],
    });
    expect(data).toMatchObject({ total: 29, applied_filters: {} });
  });

  describe('facilities asked for', () => {
    it('are named when they don’t exist, one and many, and the call named returns ones that do', async () => {
      const { data } = await find({ facility_ids: ['nope'] });
      expect(data).toMatchObject({ tours: [], total: 0 });
      expect(data.notice).toMatch(/^No facility has the ID nope;/);
      expect(data.notice).toContain('recreation_find_facilities returns the IDs to pass.');
      expect(data.notice).not.toContain('No tour matched');
      expect(await noticeOf({ facility_ids: ['nope', 'gone'] })).toMatch(
        /^No facility has the ID nope or gone;/,
      );
      const { facilities } = (
        await call(findFacilitiesTool, { kinds: ['ticket', 'timed_entry'], query: 'mammoth' })
      ).data;
      const found = facilities.map(({ facility_id }) => facility_id);
      expect(await ids({ facility_ids: found })).toHaveLength(20);
    });

    it('are named when they have no tours, one and many', async () => {
      const { data } = await find({ facility_ids: [LOOK_ROCK], max_minutes: 60 });
      expect(data).toMatchObject({ tours: [], total: 0 });
      expect(data.notice).toBe(
        `RIDB publishes no tours for "Look Rock Campground" (${LOOK_ROCK}). Recreation.gov's page list is incomplete (not read yet), so retired records may appear.`,
      );
      expect(await noticeOf({ facility_ids: [LOOK_ROCK, PINEGROVE] })).toContain(
        `RIDB publishes no tours for "Look Rock Campground" (${LOOK_ROCK}) and "PINEGROVE" (${PINEGROVE}).`,
      );
    });

    it('don’t keep the others from answering', async () => {
      const { data } = await find({ facility_ids: ['nope', LOOK_ROCK, BLANCHARD_SPRINGS] });
      expect(data.total).toBe(3);
      expect(data.notice).toContain('No facility has the ID nope;');
      expect(data.notice).toContain('RIDB publishes no tours for "Look Rock Campground"');
    });

    it('are all read up to ten', async () => {
      const ten = [...Array.from({ length: 9 }, (_, i) => `x${i}`), MAMMOTH_CAVE];
      const { data, text } = await find({ facility_ids: [...ten, 'x0', ' '] });
      expect(data.total).toBe(20);
      expect(data).not.toHaveProperty('unread_facility_ids');
      expect(text).not.toContain('Unread facility IDs');
      expect(data.notice).not.toContain('were read');
    });

    it('are read up to the tenth, and the rest named for another call', async () => {
      const ten = [...Array.from({ length: 9 }, (_, i) => `x${i}`), MAMMOTH_CAVE];
      const facility_ids = [...ten, BLANCHARD_SPRINGS, 'x9'];
      const pages = [
        await find({ facility_ids, limit: 15 }),
        await find({ facility_ids, limit: 15, offset: 15 }),
      ];
      for (const { data, text } of pages) {
        expect(data.total).toBe(20);
        expect(new Set(data.tours.map(({ facility_id }) => facility_id))).toEqual(
          new Set([MAMMOTH_CAVE]),
        );
        expect(data.applied_filters).toEqual({ facility_ids: ten });
        expect(data.unread_facility_ids).toEqual([BLANCHARD_SPRINGS, 'x9']);
        expect(data.notice).toContain(
          `The first 10 of 12 facility_ids were read. Pass the other 2 in another call: ${BLANCHARD_SPRINGS}, x9.`,
        );
        expect(data.notice).not.toContain(`ID x9`);
        expect(text).toContain(`**Unread facility IDs:** ${BLANCHARD_SPRINGS}, x9`);
      }
      const rest = await find({ facility_ids: [BLANCHARD_SPRINGS, 'x9'] });
      expect(rest.data.total).toBeGreaterThan(0);
      expect(rest.data).not.toHaveProperty('unread_facility_ids');
    });
  });

  it('names the filter to drop, and dropping it works', async () => {
    const input: Input = { facility_ids: [MAMMOTH_CAVE], tour_type: 'cave', max_minutes: 10 };
    expect(await noticeOf(input)).toContain('No tour matched. Without max_minutes, 20 match.');
    const { max_minutes: _, ...without } = input;
    expect(await ids(without)).toHaveLength(20);
    // The facility is offered only when no other filter helps.
    const elsewhere: Input = { state: 'AR', query: 'annual pass' };
    expect(await noticeOf({ ...elsewhere, facility_ids: [MAMMOTH_CAVE] })).toContain(
      'No tour matched. Without facility_ids, 1 matches.',
    );
    expect(await ids(elsewhere)).toEqual(['101']);
  });

  it('says an unknown area_id is unknown, and the call named finds one', async () => {
    expect(await noticeOf({ area_id: '999999' })).toContain(
      'No area has the ID 999999; area_id values come from recreation_find_areas.',
    );
    const { areas } = (
      await call(findAreasTool, { query: 'mammoth cave' } as z.input<typeof findAreasTool.input>)
    ).data;
    expect(await ids({ area_id: areas[0]?.area_id })).toHaveLength(20);
  });

  it('walks every page once and says so past the end, one and many', async () => {
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data } = await find({ limit: 8, offset });
      seen.push(...data.tours.map(({ tour_id }) => tour_id));
      offset = data.next_offset;
    }
    expect(seen).toHaveLength(29);
    expect(new Set(seen).size).toBe(29);

    const whole = (await find({ limit: 29 })).data;
    expect(whole.tours).toHaveLength(29);
    expect(whole).not.toHaveProperty('next_offset');
    const past = (await find({ offset: 29 })).data;
    expect(past).toMatchObject({ tours: [], total: 29 });
    expect(past).not.toHaveProperty('next_offset');
    expect(past.notice).toContain('Offset 29 is past the end: 29 tours match.');
    expect(await noticeOf({ tour_type: 'pass', offset: 1 })).toContain(
      'Offset 1 is past the end: 1 tour matches.',
    );
  });

  it('fails with unknown_state, and its recovery works', async () => {
    const failure = await fail(findToursTool, { state: 'Kentuky' });
    const recovery = recoveryOf(findToursTool, 'unknown_state');
    expect(failure.data).toMatchObject({ reason: 'unknown_state', recovery: { hint: recovery } });
    expect(failure.message).toContain('Kentucky (KY)');
    expect(failure.text).toContain(recovery);
    for (const state of ['KY', 'Kentucky']) {
      expect((await find({ state })).data.total).toBe(20);
    }
  });

  it.each<[what: string, input: unknown, field: string]>([
    ['an unknown effort', { effort: ['gentle'] }, 'effort'],
    ['a tour of 0 minutes', { max_minutes: 0 }, 'max_minutes'],
    ['a fraction of a step', { max_steps: 2.5 }, 'max_steps'],
    ['a negative tour distance', { max_distance_miles: -1 }, 'max_distance_miles'],
    ['a limit of 0', { limit: 0 }, 'limit'],
    ['a negative offset', { offset: -1 }, 'offset'],
    ['a longitude off the globe', { near: { latitude: 0, longitude: 181 } }, 'longitude'],
  ])('refuses %s, by name', async (_what, input, field) => {
    const { code, message } = await fail(findToursTool, input);
    expect(code).toBe(-32602);
    expect(message).toContain(field);
  });

  // Last, since they change the page lists the suite serves.
  describe('page lists', () => {
    const HIDDEN = ['1008', '101', '108', '109', '122', '124', '142', '2', '45', '97'];

    it('retains the nearest recorded match when other pages have no location', async () => {
      publishPages(directory.mirrorDir, {
        '/tour/sitemap1.xml.gz': ['/ticket/233266/ticket/101'],
        '/timedentry_tour/sitemap1.xml.gz': ['/timed-entry/10086910/ticket/unplaced'],
      });
      for (const tour_ids of [[], ['unplaced', '101']]) {
        const input = {
          tour_ids,
          near: { ...AT_MAMMOTH_CAVE, radius_miles: 50 },
          tour_type: 'Pass',
        };
        const { data, text } = await find(input);
        expect(data.notice).toContain('without a location for near');
        expect(data.notice).toContain(
          'nearest recorded tour is "Adult Annual Pass" at 347.6 miles',
        );
        expect(text).toContain('near.radius_miles: 348 reaches it.');
        expect(await ids({ ...input, near: { ...AT_MAMMOTH_CAVE, radius_miles: 348 } })).toEqual([
          '101',
        ]);
      }
    });

    it('hide nothing while one is missing', async () => {
      const { '/tour/sitemap1.xml.gz': _, ...read } = REAL_PAGES;
      publishPages(directory.mirrorDir, read, { unread: ['/tour/sitemap1.xml.gz'] });
      const { data } = await find({});
      expect(data).toMatchObject({ total: 29, hidden_unlisted: 0 });
      expect(data.notice).toContain('page list is incomplete (12 of 13 files read)');
      const listed = new Map(data.tours.map((tour) => [tour.tour_id, tour.listed]));
      expect(listed.get('10086911')).toBe(true);
      expect(listed.get('106')).toBeUndefined();
    });

    it('hide the ten tours without a page once all are read', async () => {
      publishPages(directory.mirrorDir, REAL_PAGES);
      const { data } = await find({});
      expect(data).toMatchObject({ total: 19, hidden_unlisted: 10, sitemap_date: '2026-12-22' });
      const shown = data.tours.map(({ tour_id }) => tour_id);
      expect(shown.filter((id) => HIDDEN.includes(id))).toEqual([]);
      for (const { listed } of data.tours) expect(listed).toBe(true);
      expect(data.notice).toBe(
        '10 unlisted tours match, including "Adult Annual Pass", "Audio Kiva Trail Tour", and "Discovery in the Dark Headlamp Tour". They have no page today; repeat with include_unlisted: true.',
      );
    });

    it('show them when asked, without a link to a missing page', async () => {
      const { data } = await find({ include_unlisted: true });
      expect(data).toMatchObject({ total: 29, hidden_unlisted: 0 });
      const unlisted = data.tours.filter(({ listed }) => listed === false);
      expect(unlisted.map(({ tour_id }) => tour_id).sort()).toEqual(HIDDEN);
      for (const tour of unlisted) expect(tour).not.toHaveProperty('booking_url');
    });

    it('lead a search that found only a hidden tour, and the call they name finds it', async () => {
      const input: Input = { query: 'headlamp' };
      const { data } = await find(input);
      expect(data).toMatchObject({ tours: [], total: 0, hidden_unlisted: 1 });
      expect(data.notice).toMatch(
        /^1 unlisted tour matches: "Discovery in the Dark Headlamp Tour"\. It has no page today; repeat with include_unlisted: true\./,
      );
      expect(data.notice).not.toContain('No tour matched.');
      expect(data.notice).toContain('Alone,');
      expect(await ids({ ...input, include_unlisted: true })).toEqual(['122']);
    });

    it('answer the design’s example, a hidden tour aside', async () => {
      const { data } = await find({ query: 'cave', state: 'KY', max_steps: 50 });
      const rows = data.tours.map((tour) => [
        tour.tour_id,
        tour.name,
        tour.duration_minutes,
        tour.effort,
        tour.distance_miles,
        tour.steps,
        tour.accessible,
      ]);
      expect(rows).toHaveLength(3);
      expect(rows).toEqual(
        expect.arrayContaining([
          ['106', 'Frozen Niagara', 75, 'easy', 0.25, 18, false],
          ['219', 'Mammoth Cave Accessible Tour', 120, 'easy', 0.5, undefined, true],
          ['99', 'Great Onyx Tour', 135, 'easy', 1, 40, false],
        ]),
      );
      expect(data.hidden_unlisted).toBe(1);
      expect(data.notice).toContain('"Mammoth Cave Accessible Tour" records no step count; it is');
    });

    it('distinguish hidden, filtered and unknown IDs beside an exact match', async () => {
      publishPages(directory.mirrorDir, REAL_PAGES);
      const input = { tour_ids: ['106', '97', '101', '29', 'gone'], facility_ids: [MAMMOTH_CAVE] };
      const { data } = await find(input);
      expect(data).toMatchObject({ tours: [{ tour_id: '106' }], hidden_unlisted: 1 });
      expect(data.notice).toContain('Hidden tour IDs: 97.');
      expect(data.notice).toContain('Filtered out tour IDs: 101.');
      expect(data.notice).toContain('no tour with the ID 29 or gone.');
      expect(data.notice).toContain(
        'Pass an entry_id in entry_ids of recreation_find_permit_entries.',
      );
      expect(await sortedIds({ ...input, include_unlisted: true })).toEqual(['106', '97']);
    });

    it('leave a hidden tour out of what isn’t recorded', async () => {
      // 101 and 142 have no length, and no page.
      const input: Input = { max_minutes: 75 };
      expect((await find(input)).data.left_out_unrecorded).toEqual({ max_minutes: 0 });
      expect((await find({ ...input, include_unlisted: true })).data.left_out_unrecorded).toEqual({
        max_minutes: 2,
      });
    });
  });
});

describe('recreation_find_tours over made-up tours', () => {
  const MARKUP = String.raw`Boat | *Dusk* \ [x](https://example.org) <b>`;
  const tour = (TourID: string, TourName: string, fields: Record<string, string> = {}) => ({
    TourID,
    FacilityID: 'dock',
    TourName,
    TourType: 'Boat Tour',
    TourDuration: '45',
    TourAccessible: 'false',
    ...fields,
  });
  const attribute = (EntityID: string, AttributeName: string, AttributeValue: string) => ({
    AttributeID: '1',
    AttributeName,
    AttributeValue,
    EntityID,
    EntityType: 'Tour',
  });
  useDirectory({
    Facilities: appendRows([
      {
        FacilityID: 'dock',
        FacilityName: 'Two\nDocks *old*',
        FacilityTypeDescription: 'Ticket Facility',
        FacilityLatitude: '0',
        FacilityLongitude: '0',
        Reservable: 'true',
        Enabled: 'true',
      },
    ]),
    Tours: appendRows([
      tour('markup', MARKUP, { TourDescription: '<p>See <b>loons</b>.</p>' }),
      // One minute is a placeholder too.
      tour('bare', 'Bare', { TourType: '', TourDuration: '1' }),
      ...Array.from({ length: 501 }, (_, i) =>
        tour(`t${String(500 - i).padStart(3, '0')}`, 'Zz Twin'),
      ),
    ]),
    TourAttributes: appendRows([
      attribute('markup', 'Physical Effort', 'Moderately easy'),
      attribute('markup', 'Num of Steps', '1'),
      attribute('markup', 'Distance (miles)', '.5'),
      attribute('markup', 'Tour Days / Hours Description', '<ul><li>Friday</li><li>*</li></ul>'),
      attribute('markup', 'Amenities', '| cups | *'),
    ]),
  });

  it('filters a boat tour by its recorded mileage, including the boundary', async () => {
    const input = { facility_ids: ['dock'], tour_type: 'boat' };
    const { data, text } = await find({ ...input, max_distance_miles: 0.5 });
    expect(factsOf(records(text)[0] ?? '')['Tour distance (miles)']).toBe('0.5');
    expect(text).not.toContain('Walk (miles)');
    expect(findToursTool.description).toContain('boat or vehicle');
    expect(findToursTool.description).toContain('description and accessibility');
    expect(data.tours).toMatchObject([{ tour_id: 'markup', distance_miles: 0.5 }]);
    expect(data.left_out_unrecorded).toEqual({ max_distance_miles: 501 });
    expect(await ids({ ...input, max_distance_miles: 0.49 })).toEqual([]);
  });

  it('keep text that looks like Markdown on both surfaces', async () => {
    const { data, text } = await find({ query: 'loons' });
    expect(data.tours).toHaveLength(1);
    expect(data.tours[0]).toMatchObject({
      name: MARKUP,
      facility_name: 'Two\nDocks *old*',
      states: [],
      effort: 'easy',
      effort_text: 'Moderately easy',
      steps: 1,
      distance_miles: 0.5,
      description: 'See **loons**.',
    });
    expect(data.tours[0]).not.toHaveProperty('state_source');
    expect(text).toContain(String.raw`### Boat \| \*Dusk\* \\ \[x\](https://example.org) \<b>`);
    expect(text).toContain('**Facility:** Two\\\nDocks \\*old\\*');
    expect(text).toContain('**States:** unknown');
    expect(text).toContain('**Description**\n\n> See **loons**.');
  });

  it('keeps tours without a recorded trait distinct from tours over the limit', async () => {
    const { data } = await find({ tour_ids: ['bare', 'markup'], max_distance_miles: 0 });
    expect(data).toMatchObject({ total: 0, left_out_unrecorded: { max_distance_miles: 1 } });
    expect(data.notice).toContain('Tour IDs missing a requested trait: bare.');
    expect(data.notice).toContain('Filtered out tour IDs: markup.');
    expect(data.notice).toContain('Without max_distance_miles, 2 match.');
  });

  it('read a placeholder of 1 minute as no length', async () => {
    const { data } = await find({ facility_ids: ['dock'], query: 'bare', max_minutes: 60 });
    expect(data).toMatchObject({ tours: [], left_out_unrecorded: { max_minutes: 1 } });
    const [bare] = (await find({ facility_ids: ['dock'], query: 'bare' })).data.tours;
    expect(bare).toMatchObject({ tour_id: 'bare', type: 'Tour' });
    expect(bare).not.toHaveProperty('duration_minutes');
  });

  it('distinguishes a missing location from an ID the directory lacks', async () => {
    const { data } = await find({ tour_ids: ['bare'], near: AT_MAMMOTH_CAVE });
    expect(data.total).toBe(0);
    expect(data.notice).toContain('Tour IDs without a location for near: bare.');
  });

  it('reads 500 distinct tour IDs and names the rest even past the last page', async () => {
    const read = Array.from({ length: 500 }, (_, i) => `t${String(i).padStart(3, '0')}`);
    expect((await find({ tour_ids: read })).data).not.toHaveProperty('unread_tour_ids');
    const tour_ids = ['', ' t000 ', ...read, 't500', 'gone'];
    for (const offset of [0, 500]) {
      const { data, text } = await find({ tour_ids, offset, limit: 1 });
      expect(data.total).toBe(500);
      expect(data.applied_filters?.tour_ids).toEqual(read);
      expect(data.unread_tour_ids).toEqual(['t500', 'gone']);
      expect(data.notice).toContain('The first 500 of 502 tour_ids were read.');
      expect(data.notice).not.toContain('no tour with the ID');
      expect(text).toContain('**Unread tour IDs:** t500, gone');
    }
  });

  it('come 500 at the cap in ID order, and above it with word that the limit was lowered', async () => {
    const input: Input = { facility_ids: ['dock'], query: 'twin' };
    const atCap = (await find({ ...input, limit: 500 })).data;
    expect(atCap.tours).toHaveLength(500);
    expect(atCap.tours[0]?.tour_id).toBe('t000');
    expect(atCap).toMatchObject({ total: 501, next_offset: 500 });
    expect(atCap.notice).not.toContain('lowered');
    const above = (await find({ ...input, limit: 501 })).data;
    expect(above.tours).toHaveLength(500);
    expect(above.notice).toContain('The limit of 501 was lowered to 500');
    expect((await find({ ...input, offset: 500 })).data.tours[0]?.tour_id).toBe('t500');
  });
});

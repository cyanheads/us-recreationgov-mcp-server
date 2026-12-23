/**
 * @fileoverview Tests for `recreation_find_campsites` over the fixture directory.
 * Expected sites and counts were taken from the published CSV rows and the
 * design's fit rule. Every successful call also checks `content[]` against
 * `structuredContent`; see `harness.ts`.
 * @module tests/tools/find-campsites.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it, vi } from 'vitest';
import { findCampsitesTool } from '@/mcp-server/tools/definitions/find-campsites.tool.js';
import {
  addCampgrounds,
  call,
  factsOf,
  fail,
  NOW,
  PAGES,
  publishPages,
  records,
  recoveryOf,
  useDirectory,
} from './harness.js';

/** Its ID lists have defaults, which their preprocess step hides from the type. */
type Input = Partial<z.input<typeof findCampsitesTool.input>>;
type Filters = Omit<Input, 'campsite_ids' | 'facility_ids'>;

const LOOK_ROCK = '10207636';
const WILDERNESS_ROAD = '258617';
const PINEGROVE = '232147';
const MICHIGAN_VALLEY = '233552';
const COURT_SHERIFF = '250001';
const UPPER_PINES = '232447';
const NEEDLES = '10060971';
const ELIZABETH_FURNACE = '10158475';
const LONG_MEADOW = '10314707';
const EARL_COOK = '10004589';
/** Every fixture campground with sites, as many as one call takes. */
const ALL = [
  LOOK_ROCK,
  WILDERNESS_ROAD,
  PINEGROVE,
  MICHIGAN_VALLEY,
  COURT_SHERIFF,
  UPPER_PINES,
  NEEDLES,
  ELIZABETH_FURNACE,
  LONG_MEADOW,
  EARL_COOK,
];
const TRAILER_30 = { type: 'trailer', length_ft: 30 } as const;

const find = (input: Input) => call(findCampsitesTool, input as Required<Input>);
const inLookRock = (input: Filters = {}) =>
  find({ limit: 100, ...input, facility_ids: [LOOK_ROCK] });
const names = async (input: Input) =>
  (await find({ limit: 500, ...input })).data.campsites.map(({ name }) => name);
const noticeOf = async (input: Input) => (await find(input)).data.notice ?? '';

/** Sites returned from every campground, by facility ID. */
async function matches(input: Filters): Promise<Record<string, number>> {
  const { data } = await find({ ...input, facility_ids: ALL, limit: 500 });
  const counts: Record<string, number> = {};
  for (const { facility_id: id } of data.campsites) counts[id] = (counts[id] ?? 0) + 1;
  return counts;
}

/** One site's row and the facts of its record. */
async function siteOf(input: Input, id: string) {
  const { data, text } = await find({ limit: 500, ...input });
  const index = data.campsites.findIndex(({ campsite_id }) => campsite_id === id);
  return { row: data.campsites[index], facts: factsOf(records(text)[index] ?? '') };
}

describe('recreation_find_campsites', () => {
  const directory = useDirectory();

  describe('one site', () => {
    it('carries every published value under its own label', async () => {
      const { row, facts } = await siteOf(
        {
          facility_ids: [WILDERNESS_ROAD],
          rig: { type: 'fifth_wheel', length_ft: 38, combined_length_ft: 50 },
          include: ['equipment'],
        },
        '10158221',
      );
      expect(row).toEqual({
        campsite_id: '10158221',
        facility_id: WILDERNESS_ROAD,
        name: 'C-02',
        loop: 'C',
        site_type: 'standard',
        raw_type: 'STANDARD ELECTRIC',
        usage: 'overnight',
        fit: 'yes',
        fit_basis: "The 50 ft combination is within the site's 50 ft maximum vehicle length.",
        max_vehicle_ft: 50,
        equipment_limit_ft: 45,
        amps: [50],
        electric: true,
        water: false,
        max_people: 8,
        driveway_ft: 61,
        driveway_entry: 'back_in',
        driveway_surface: 'paved',
        overhead_clearance_ft: 14,
        shade: 'yes',
        accessible: false,
        pets_allowed: true,
        latitude: 36.601807,
        longitude: -83.632513,
        booking_url: 'https://www.recreation.gov/camping/campsites/10158221',
        equipment: [
          { name: 'Tent' },
          { name: 'RV', max_length_ft: 50 },
          { name: 'Trailer', max_length_ft: 45 },
          { name: 'PICKUP CAMPER', max_length_ft: 45 },
          { name: 'POP UP', max_length_ft: 45 },
          { name: 'VEHICLE' },
          { name: 'FIFTH WHEEL', max_length_ft: 45 },
          { name: 'LARGE TENT OVER 9X12`' },
          { name: 'SMALL TENT' },
          { name: 'CARAVAN/CAMPER VAN', max_length_ft: 45 },
          { name: 'CAR' },
        ],
      });
      expect(facts).toMatchObject({
        'Campsite ID': '10158221',
        'Facility ID': WILDERNESS_ROAD,
        Loop: 'C',
        Type: 'standard',
        'RIDB type': 'STANDARD ELECTRIC',
        Usage: 'overnight',
        Fit: 'yes',
        'Maximum vehicle (ft)': '50',
        'Limit for this rig (ft)': '45',
        'Driveway (ft)': '61',
        Entry: 'back_in',
        Surface: 'paved',
        'Overhead clearance (ft)': '14',
        Electric: 'yes',
        Amps: '50',
        Water: 'no',
        'Most people': '8',
        Shade: 'yes',
        'Pets allowed': 'yes',
        'Marked accessible': 'no',
        Latitude: '36.601807',
        Longitude: '-83.632513',
        Equipment:
          'Tent; RV (50 ft); Trailer (45 ft); PICKUP CAMPER (45 ft); POP UP (45 ft); VEHICLE; FIFTH WHEEL (45 ft); LARGE TENT OVER 9X12`; SMALL TENT; CARAVAN/CAMPER VAN (45 ft); CAR',
      });
      for (const absent of ['Sewer', 'Most vehicles', 'Accessible basis', 'Attributes']) {
        expect(facts).not.toHaveProperty(absent);
      }
    });

    it('leaves out what isn’t published, on both surfaces', async () => {
      const { row, facts } = await siteOf({ facility_ids: [LOOK_ROCK] }, '10207637');
      expect(row).toEqual({
        campsite_id: '10207637',
        facility_id: LOOK_ROCK,
        name: '1',
        site_type: 'standard',
        raw_type: 'STANDARD NONELECTRIC',
        usage: 'overnight',
        electric: false,
        accessible: false,
        latitude: 35.63707,
        longitude: -83.93597,
        booking_url: 'https://www.recreation.gov/camping/campsites/10207637',
      });
      expect(Object.keys(facts)).toEqual([
        'Campsite ID',
        'Facility ID',
        'Type',
        'RIDB type',
        'Usage',
        'Electric',
        'Marked accessible',
        'Latitude',
        'Longitude',
        'Booking page',
      ]);
    });

    it('reads a day-use shelter and several amperages', async () => {
      const shelter = await siteOf({ facility_ids: [MICHIGAN_VALLEY] }, '28071');
      expect(shelter.row).toMatchObject({
        site_type: 'day_use',
        usage: 'day',
        max_vehicles: 41,
        max_people: 200,
        amps: [15],
        accessible: true,
        accessible_basis: 'attribute',
      });
      // Its maximum vehicle length is published as 0, which states nothing.
      expect(shelter.row).not.toHaveProperty('max_vehicle_ft');
      expect(shelter.facts).toMatchObject({
        'Most vehicles': '41',
        'Accessible basis': 'attribute',
      });
      const electric = await siteOf({ facility_ids: [MICHIGAN_VALLEY] }, '28007');
      expect(electric.row?.amps).toEqual([30, 50]);
      expect(electric.facts.Amps).toBe('30, 50');
    });
  });

  describe('include', () => {
    it('adds attributes as written', async () => {
      const { row, facts } = await siteOf(
        { facility_ids: [LOOK_ROCK], include: ['attributes'] },
        '10207637',
      );
      expect(row?.attributes).toEqual({
        'CAMPFIRE RINGS': 'Campfire Rings',
        'PICNIC TABLES': 'Picnic Tables',
        'TENT PADS': 'Tent Pads',
      });
      expect(row).not.toHaveProperty('equipment');
      expect(facts.Attributes).toBe(
        'CAMPFIRE RINGS: Campfire Rings; PICNIC TABLES: Picnic Tables; TENT PADS: Tent Pads',
      );
      const full = await siteOf(
        { facility_ids: [WILDERNESS_ROAD], include: ['attributes'] },
        '10158221',
      );
      expect(Object.keys(full.row?.attributes ?? {})).toHaveLength(27);
      // What the typed fields read as not stated keeps its own text here.
      expect(full.row?.attributes).toMatchObject({ 'Site Length': '0', 'Shower/Bath Type': 'N/A' });
    });

    it('takes both, and says when the equipment list is empty', async () => {
      const { row, facts } = await siteOf(
        { facility_ids: [LOOK_ROCK], include: ['equipment', 'attributes'] },
        '10207637',
      );
      expect(row?.equipment).toEqual([]);
      expect(facts.Equipment).toBe('none listed');
      expect(Object.keys(row?.attributes ?? {})).toHaveLength(3);
    });
  });

  it.each<[filter: string, input: Filters, expected: Record<string, number>]>([
    [
      'no filter, day use included',
      {},
      {
        [LOOK_ROCK]: 68,
        [WILDERNESS_ROAD]: 45,
        [PINEGROVE]: 46,
        [MICHIGAN_VALLEY]: 5,
        [COURT_SHERIFF]: 3,
        [UPPER_PINES]: 3,
        [NEEDLES]: 3,
        [ELIZABETH_FURNACE]: 1,
        [LONG_MEADOW]: 1,
        [EARL_COOK]: 2,
      },
    ],
    [
      'hookups',
      { hookups: ['electric'] },
      { [LOOK_ROCK]: 10, [WILDERNESS_ROAD]: 43, [MICHIGAN_VALLEY]: 3, [EARL_COOK]: 2 },
    ],
    ['two hookups', { hookups: ['electric', 'water'] }, { [LOOK_ROCK]: 10, [MICHIGAN_VALLEY]: 3 }],
    [
      'min_amps',
      { min_amps: 50 },
      { [LOOK_ROCK]: 10, [WILDERNESS_ROAD]: 43, [MICHIGAN_VALLEY]: 2 },
    ],
    [
      'site_types, any of them',
      { site_types: ['rv', 'group'] },
      {
        [LOOK_ROCK]: 4,
        [WILDERNESS_ROAD]: 1,
        [MICHIGAN_VALLEY]: 1,
        [UPPER_PINES]: 1,
        [NEEDLES]: 3,
      },
    ],
    [
      'min_people',
      { min_people: 9 },
      { [WILDERNESS_ROAD]: 1, [MICHIGAN_VALLEY]: 2, [NEEDLES]: 3, [EARL_COOK]: 2 },
    ],
    [
      'accessible',
      { accessible: true },
      {
        [LOOK_ROCK]: 1,
        [WILDERNESS_ROAD]: 2,
        [PINEGROVE]: 16,
        [MICHIGAN_VALLEY]: 1,
        [ELIZABETH_FURNACE]: 1,
      },
    ],
    [
      'accessible: false',
      { accessible: false },
      {
        [LOOK_ROCK]: 67,
        [WILDERNESS_ROAD]: 43,
        [PINEGROVE]: 30,
        [MICHIGAN_VALLEY]: 4,
        [COURT_SHERIFF]: 3,
        [UPPER_PINES]: 3,
        [NEEDLES]: 3,
        [LONG_MEADOW]: 1,
        [EARL_COOK]: 2,
      },
    ],
    [
      'pets_allowed',
      { pets_allowed: true },
      {
        [LOOK_ROCK]: 61,
        [WILDERNESS_ROAD]: 45,
        [PINEGROVE]: 46,
        [MICHIGAN_VALLEY]: 5,
        [COURT_SHERIFF]: 3,
        [UPPER_PINES]: 3,
        [NEEDLES]: 3,
        [ELIZABETH_FURNACE]: 1,
        [EARL_COOK]: 2,
      },
    ],
    [
      'driveway_entry',
      { driveway_entry: ['pull_through'] },
      {
        [LOOK_ROCK]: 8,
        [WILDERNESS_ROAD]: 1,
        [PINEGROVE]: 23,
        [MICHIGAN_VALLEY]: 1,
        [NEEDLES]: 1,
      },
    ],
    [
      'driveway_entry, any of them',
      { driveway_entry: ['parallel', 'pull_through'] },
      {
        [LOOK_ROCK]: 24,
        [WILDERNESS_ROAD]: 1,
        [PINEGROVE]: 23,
        [MICHIGAN_VALLEY]: 1,
        [NEEDLES]: 1,
      },
    ],
    [
      'water_proximity',
      { water_proximity: ['lakefront', 'island'] },
      { [COURT_SHERIFF]: 1, [EARL_COOK]: 2 },
    ],
    ['usage', { usage: 'day' }, { [MICHIGAN_VALLEY]: 1, [EARL_COOK]: 2 }],
    ['loop', { loop: 'b' }, { [WILDERNESS_ROAD]: 19, [EARL_COOK]: 1 }],
    [
      'rig',
      { rig: TRAILER_30 },
      {
        [LOOK_ROCK]: 16,
        [WILDERNESS_ROAD]: 12,
        [PINEGROVE]: 45,
        [MICHIGAN_VALLEY]: 4,
        [COURT_SHERIFF]: 2,
        [ELIZABETH_FURNACE]: 1,
        [LONG_MEADOW]: 1,
      },
    ],
    // Each pair below returns fewer sites than either of its filters alone.
    [
      'rig and hookups',
      { rig: TRAILER_30, hookups: ['electric'] },
      { [LOOK_ROCK]: 8, [WILDERNESS_ROAD]: 12, [MICHIGAN_VALLEY]: 3 },
    ],
    ['rig and loop', { rig: TRAILER_30, loop: 'B' }, { [WILDERNESS_ROAD]: 10 }],
    [
      'rig and accessible',
      { rig: TRAILER_30, accessible: true },
      { [PINEGROVE]: 16, [MICHIGAN_VALLEY]: 1, [ELIZABETH_FURNACE]: 1 },
    ],
    ['accessible and min_people', { accessible: true, min_people: 9 }, { [MICHIGAN_VALLEY]: 1 }],
    [
      'site_types and min_people',
      { site_types: ['tent_only'], min_people: 9 },
      { [WILDERNESS_ROAD]: 1, [NEEDLES]: 1 },
    ],
    [
      'driveway_entry and water_proximity',
      { driveway_entry: ['back_in'], water_proximity: ['lakefront'] },
      { [COURT_SHERIFF]: 1 },
    ],
    [
      'driveway_entry, water_proximity, and rig',
      {
        driveway_entry: ['back_in'],
        water_proximity: ['lakefront'],
        rig: { type: 'motorhome', length_ft: 30 },
      },
      { [COURT_SHERIFF]: 1 },
    ],
    [
      'driveway_entry, water_proximity, and a rig too long for it',
      {
        driveway_entry: ['back_in'],
        water_proximity: ['lakefront'],
        rig: { type: 'motorhome', length_ft: 41 },
      },
      {},
    ],
    ['usage and min_people', { usage: 'day', min_people: 100 }, { [MICHIGAN_VALLEY]: 1 }],
    ['loop and hookups', { loop: 'A', hookups: ['water'] }, { [MICHIGAN_VALLEY]: 1 }],
  ])('filters by %s', async (_filter, input, expected) => {
    expect(await matches(input)).toEqual(expected);
  });

  it('reports the filters as they ran', async () => {
    const { data, text } = await find({
      facility_ids: [` ${WILDERNESS_ROAD} `, WILDERNESS_ROAD],
      rig: { ...TRAILER_30, combined_length_ft: 50 },
      hookups: ['Electric' as 'electric'],
      loop: ' c ',
    });
    expect(data.applied_filters).toEqual({
      facility_ids: [WILDERNESS_ROAD],
      usage: 'any',
      hookups: ['electric'],
      rig: { type: 'trailer', length_ft: 30, combined_length_ft: 50 },
      fits: ['yes', 'unknown'],
      loop: 'c',
    });
    expect(text).toContain('; fits = yes, unknown; loop = c');
  });

  it('returns the driveway entry and the water a site is on as the filters name them', async () => {
    const lake = await siteOf({ facility_ids: [COURT_SHERIFF] }, '92675');
    expect(lake.row).toMatchObject({ driveway_entry: 'back_in', water_proximity: ['lakefront'] });
    expect(lake.facts).toMatchObject({ Entry: 'back_in', 'Proximity to water': 'lakefront' });
    const dry = await siteOf({ facility_ids: [COURT_SHERIFF] }, '92023');
    expect(dry.row).not.toHaveProperty('water_proximity');
    expect(dry.facts).not.toHaveProperty('Proximity to water');
  });

  describe('campsite_ids', () => {
    // Site n of Look Rock. For a 30 ft trailer, 45 is a yes, 1 is unknown, and 41 is a no.
    const lookRock = (site: number) => String(10_207_636 + site);
    const YES = lookRock(45);
    const UNKNOWN = lookRock(1);
    const NO = lookRock(41);
    const C_02 = '10158221';
    const ids = async (input: Input) =>
      (await find(input)).data.campsites.map(({ campsite_id }) => campsite_id);

    it('looks a site up without its campground', async () => {
      const rig = { type: 'trailer', length_ft: 28 } as const;
      const { data, text } = await find({ campsite_ids: [C_02], rig });
      expect(data.total).toBe(1);
      expect(data.campsites[0]).toMatchObject({
        campsite_id: C_02,
        facility_id: WILDERNESS_ROAD,
        fit: 'yes',
      });
      const { row } = await siteOf({ facility_ids: [WILDERNESS_ROAD], rig }, C_02);
      expect(data.campsites).toEqual([row]);
      // The campground is the one the answer is about, and its other sites are only counted.
      expect(data.per_facility).toEqual([
        {
          facility_id: WILDERNESS_ROAD,
          found: true,
          name: 'Wilderness Road Campground',
          site_count: 45,
          matching: 1,
          unknown_fit: 0,
        },
      ]);
      expect(data.applied_filters).toEqual({
        campsite_ids: [C_02],
        usage: 'any',
        rig: { type: 'trailer', length_ft: 28 },
        fits: ['yes', 'unknown', 'no'],
      });
      expect(text).toContain(`campsite_ids = ${C_02}`);
      expect((await find({ campsite_ids: [C_02] })).data).not.toHaveProperty('notice');
    });

    it('returns every verdict unless fits says which', async () => {
      const input = { campsite_ids: [NO, UNKNOWN, YES], rig: TRAILER_30 } satisfies Input;
      const { data } = await find(input);
      expect(data.campsites.map(({ campsite_id, fit }) => [campsite_id, fit])).toEqual([
        [YES, 'yes'],
        [UNKNOWN, 'unknown'],
        [NO, 'no'],
      ]);
      expect(data.notice).not.toContain('left out');
      const only = (await find({ ...input, fits: ['yes'] })).data;
      expect(only.campsites.map(({ campsite_id }) => campsite_id)).toEqual([YES]);
      expect(only.applied_filters?.fits).toEqual(['yes']);
      expect(only.notice).toContain(`Sites asked for but left out: ${NO} and ${UNKNOWN} by fits.`);
      // Nothing is hidden here, so no other verdict is offered.
      const no = await noticeOf({ campsite_ids: [NO], rig: TRAILER_30 });
      expect(no).toContain('No site is confirmed for a 30 ft trailer: 1 is no.');
      expect(no).not.toContain('Repeat with fits');
    });

    it('reads a repeated, padded, or numeric ID as one', async () => {
      const { data } = await find({
        campsite_ids: [` ${C_02}`, C_02, Number(C_02), ''] as string[],
      });
      expect(data.total).toBe(1);
      expect(data.applied_filters?.campsite_ids).toEqual([C_02]);
    });

    it('keeps the campgrounds in the order their sites were named, and pages through them', async () => {
      const campsite_ids = [C_02, NO, '53617', '10158220', YES];
      const { data } = await find({ campsite_ids });
      expect(data.per_facility.map(({ facility_id, matching }) => [facility_id, matching])).toEqual(
        [
          [WILDERNESS_ROAD, 2],
          [LOOK_ROCK, 2],
          [PINEGROVE, 1],
        ],
      );
      const all = data.campsites.map(({ campsite_id }) => campsite_id);
      expect(all).toEqual(['10158220', C_02, NO, YES, '53617']);
      const first = (await find({ campsite_ids, limit: 2 })).data;
      expect(first).toMatchObject({ total: 5, next_offset: 2 });
      expect(await ids({ campsite_ids, limit: 2, offset: 4 })).toEqual(['53617']);
      expect(await noticeOf({ campsite_ids, offset: 5 })).toBe(
        'Offset 5 is past the end: 5 sites match.',
      );
    });

    it('with facility_ids, keeps the sites that are at one of them', async () => {
      const both = (await find({ facility_ids: [LOOK_ROCK], campsite_ids: [YES, C_02] })).data;
      expect(both.campsites.map(({ campsite_id }) => campsite_id)).toEqual([YES]);
      expect(both.per_facility.map(({ facility_id }) => facility_id)).toEqual([LOOK_ROCK]);
      expect(both.applied_filters).toMatchObject({
        facility_ids: [LOOK_ROCK],
        campsite_ids: [YES, C_02],
      });
      expect(both.notice).toBe(
        `Sites asked for that are not at a facility in facility_ids: ${C_02} (facility ${WILDERNESS_ROAD}).`,
      );

      const none = (await find({ facility_ids: [PINEGROVE, 'nope'], campsite_ids: [YES, C_02] }))
        .data;
      expect(none).toMatchObject({ campsites: [], total: 0 });
      expect(none.per_facility).toMatchObject([
        { facility_id: PINEGROVE, found: true, site_count: 46, matching: 0 },
        { facility_id: 'nope', found: false, site_count: 0 },
      ]);
      // Pinegrove has sites, just not these.
      expect(none.notice).toBe(
        `No facility has the ID nope; recreation_find_campgrounds returns the IDs to pass. Sites asked for that are not at a facility in facility_ids: ${YES} (facility ${LOOK_ROCK}) and ${C_02} (facility ${WILDERNESS_ROAD}).`,
      );
    });

    it('names an unknown ID, and what else it stands for', async () => {
      // A site held for management, Look Rock itself, a tour, and a vehicle permit only the history has.
      const { data } = await find({
        campsite_ids: ['nope', '10207638', C_02, LOOK_ROCK, '106', '250848'],
      });
      expect(data.campsites.map(({ campsite_id }) => campsite_id)).toEqual([C_02]);
      expect(data.notice).toBe(
        'The directory has no public campsite with the ID nope, 10207638, 10207636, 106, or 250848. 10207636 is a facility_id. 106 is a tour_id (facility 234640). 250848 is a facility_id. Pass a facility_id in facility_ids.',
      );
      const none = (await find({ campsite_ids: ['nope'], rig: TRAILER_30 })).data;
      expect(none).toMatchObject({ campsites: [], per_facility: [], total: 0 });
      expect(none.notice).toBe('The directory has no public campsite with the ID nope.');
    });

    it('says which filter leaves a known site out, and whether RIDB states the value', async () => {
      // C-02 has power and no water, site 1 publishes next to nothing, and 28071 is a day-use shelter with both.
      const { data } = await find({
        campsite_ids: [C_02, UNKNOWN, '28071', NO],
        hookups: ['electric', 'water'],
        pets_allowed: true,
        usage: 'overnight',
      });
      expect(data.total).toBe(1);
      expect(data.campsites[0]?.campsite_id).toBe(NO);
      expect(data.notice).toBe(
        `Sites asked for but left out: ${C_02} by hookups; ${UNKNOWN} by hookups and pets_allowed (not stated); 28071 by usage.`,
      );
      expect(await noticeOf({ campsite_ids: [C_02], water_proximity: ['lakefront'] })).toBe(
        `No site matched. Sites asked for but left out: ${C_02} by water_proximity (not stated).`,
      );
    });

    it('checks the loop against all of the campground’s', async () => {
      expect(await ids({ campsite_ids: [C_02, '10158220'], loop: 'c' })).toEqual([
        '10158220',
        C_02,
      ]);
      // Wilderness Road has a loop B; this site isn't in it.
      expect(await noticeOf({ campsite_ids: [C_02], loop: 'B' })).toBe(
        `No site matched. Sites asked for but left out: ${C_02} by loop.`,
      );
      expect(await noticeOf({ campsite_ids: [C_02], loop: 'Z' })).toMatch(
        /^No site matched\. No loop is named "Z"; the loops are .*"B".*"C"/,
      );
    });

    it.each<[what: string, input: unknown]>([
      ['neither', {}],
      ['an empty list', { facility_ids: [] }],
      ['blanks', { facility_ids: [' '], campsite_ids: '' }],
      ['only filters', { rig: TRAILER_30, driveway_entry: ['pull_through'] }],
      ['a rig that would fail too', { rig: { type: 'trailer' } }],
    ])('fails with scope_missing on %s, and its recovery works', async (_what, input) => {
      const failure = await fail(findCampsitesTool, input);
      const recovery = recoveryOf(findCampsitesTool, 'scope_missing');
      expect(failure.data).toMatchObject({ reason: 'scope_missing', recovery: { hint: recovery } });
      expect(failure.message).toBe('Neither facility_ids nor campsite_ids was given.');
      expect(failure.text).toContain(recovery);
      expect(recovery).toContain('facility_ids');
      expect(recovery).toContain('campsite_ids');
    });
  });

  describe('the Look Rock example', () => {
    const input = { rig: TRAILER_30, hookups: ['electric'] } satisfies Filters;

    it('has 8 electric sites, none of them settled', async () => {
      const { data, text } = await inLookRock(input);
      expect(data.campsites.map(({ fit, name }) => [name, fit])).toEqual(
        ['37', '38', '46', '56', '58', '60', '67', '68'].map((name) => [name, 'unknown']),
      );
      const basis = Object.fromEntries(data.campsites.map((site) => [site.name, site.fit_basis]));
      expect(basis['37']).toBe('The site publishes no length limit.');
      expect(basis['46']).toBe(
        'The only published limit is a 36 ft maximum vehicle length, which counts the trailer and tow vehicle together.',
      );
      expect(data.per_facility).toEqual([
        {
          facility_id: LOOK_ROCK,
          found: true,
          name: 'Look Rock Campground',
          site_count: 68,
          matching: 0,
          unknown_fit: 8,
        },
      ]);
      expect(text).toContain('**Sites:** 68 · **Matching:** 0 · **Unknown fit:** 8');
      expect(data.notice).toContain(
        'No site is confirmed for a 30 ft trailer: 8 are unknown and 2 are no. The longest limit these sites publish for the rig alone is 26 ft. Where only a maximum vehicle length is published, which counts the tow vehicle too, the longest is 48 ft. Repeat with fits: [no] for the reason at each.',
      );
    });

    it('rules out sites 41 and 43, and says why', async () => {
      const { data } = await inLookRock({ ...input, fits: ['no'] });
      expect(
        data.campsites.map((site) => [
          site.name,
          site.fit,
          site.equipment_limit_ft,
          site.fit_basis,
        ]),
      ).toEqual([
        ['41', 'no', 26, "The 30 ft trailer is longer than the site's 26 ft limit for trailers."],
        [
          '43',
          'no',
          undefined,
          "The 30 ft trailer is longer than the site's 20 ft maximum vehicle length.",
        ],
      ]);
    });
  });

  describe('fits', () => {
    const YES = ['26', '45'];
    const UNKNOWN = '1 3 17 37 38 39 46 50 56 58 60 61 67 68'.split(' ');
    const inFit = (fits: Input['fits']) =>
      names({ facility_ids: [LOOK_ROCK], rig: TRAILER_30, fits });

    it('returns the verdicts asked for, best first, each in site order', async () => {
      expect(await inFit(undefined)).toEqual([...YES, ...UNKNOWN]);
      expect(await inFit([])).toEqual([...YES, ...UNKNOWN]);
      expect(await inFit(['yes'])).toEqual(YES);
      expect(await inFit(['unknown'])).toEqual(UNKNOWN);
      expect(await inFit(['no'])).toHaveLength(52);
      const all = await inFit(['No' as 'no', 'unknown', 'yes']);
      expect(all).toHaveLength(68);
      expect(all.slice(0, 18)).toEqual([...YES, ...UNKNOWN, '4', '5']);
    });

    it('leaves the counts by facility alone', async () => {
      for (const fits of [['yes'], ['no'], ['yes', 'unknown', 'no']] as const) {
        const { data } = await inLookRock({ rig: TRAILER_30, fits: [...fits] });
        expect(data.per_facility[0]).toMatchObject({
          site_count: 68,
          matching: 2,
          unknown_fit: 14,
        });
      }
    });

    it('is ignored without a rig, and says so', async () => {
      const { data } = await inLookRock({ fits: ['no'] });
      expect(data.total).toBe(68);
      expect(data.campsites[0]).not.toHaveProperty('fit');
      expect(data.campsites[0]).not.toHaveProperty('fit_basis');
      expect(data.applied_filters).not.toHaveProperty('fits');
      expect(data.notice).toBe('fits applies only with a rig, so it was ignored.');
      expect((await inLookRock()).data).not.toHaveProperty('notice');
    });
  });

  describe('order', () => {
    it('reads the digits in site names as numbers', async () => {
      const numbers = Array.from({ length: 69 }, (_, i) => String(i + 1));
      // Site 2 is held for management, so it is never returned.
      expect(await names({ facility_ids: [LOOK_ROCK] })).toEqual(
        numbers.filter((name) => name !== '2'),
      );
    });

    it('keeps the facilities as asked and sorts loops inside each', async () => {
      const valley = ['A 15', 'C 04', 'F 09', 'SHEL#5', 'WIGGER'];
      const cook = ['Earl Cook 1', 'Earl Cook 2'];
      expect(await names({ facility_ids: [MICHIGAN_VALLEY, EARL_COOK] })).toEqual([
        ...valley,
        ...cook,
      ]);
      expect(await names({ facility_ids: [EARL_COOK, MICHIGAN_VALLEY] })).toEqual([
        ...cook,
        ...valley,
      ]);
    });
  });

  describe('loop', () => {
    it('matches the whole name, trimmed, in any case', async () => {
      const inPine = async (loop: string) =>
        (await find({ facility_ids: [PINEGROVE], loop })).data.total;
      expect(await inPine('PINE')).toBe(46);
      expect(await inPine('  pine ')).toBe(46);
      expect(await inPine('PIN')).toBe(0);
      expect(await inPine('  ')).toBe(46);
    });

    it('names the loops there are when none has that name', async () => {
      expect(await noticeOf({ facility_ids: [MICHIGAN_VALLEY], loop: 'Z' })).toBe(
        'No site matched. Without loop, 5 match. No loop is named "Z"; the loops are "A", "C", "F", and "MVAL".',
      );
      expect(await noticeOf({ facility_ids: [LOOK_ROCK], loop: 'Z' })).toContain(
        'None of these sites names a loop.',
      );
      // The loop exists, so its name isn't the problem.
      const known = await noticeOf({ facility_ids: [MICHIGAN_VALLEY], loop: 'A', min_people: 9 });
      expect(known).toContain('No site matched.');
      expect(known).not.toContain('No loop is named');
    });

    it('speaks of all of a campground’s loops, whichever usage was asked for', async () => {
      // All three sites are overnight ones, in this loop.
      const input: Input = { facility_ids: [UPPER_PINES], loop: 'Upper Pines', usage: 'day' };
      expect(await noticeOf(input)).toBe(
        'No site matched. Only day-use sites were searched; with usage: any, 3 sites match.',
      );
      expect((await find({ ...input, usage: 'any' })).data.total).toBe(3);
      // Its one day-use site is in MVAL.
      expect(
        await noticeOf({ facility_ids: [MICHIGAN_VALLEY], loop: 'Z', usage: 'day' }),
      ).toContain('No loop is named "Z"; the loops are "A", "C", "F", and "MVAL".');
    });
  });

  describe('paging', () => {
    it('walks every site once', async () => {
      const seen: string[] = [];
      const sizes: number[] = [];
      let offset: number | undefined = 0;
      while (offset !== undefined) {
        const { data } = await inLookRock({ limit: 20, offset });
        expect(data.total).toBe(68);
        seen.push(...data.campsites.map(({ campsite_id }) => campsite_id));
        sizes.push(data.campsites.length);
        offset = data.next_offset;
      }
      expect(sizes).toEqual([20, 20, 20, 8]);
      expect(new Set(seen).size).toBe(68);
    });

    it('says how many match past the end', async () => {
      const last = (await inLookRock({ offset: 67 })).data;
      expect(last.campsites.map(({ name }) => name)).toEqual(['69']);
      expect(last).not.toHaveProperty('next_offset');
      expect(last).not.toHaveProperty('notice');
      const past = (await inLookRock({ offset: 68 })).data;
      expect(past).toMatchObject({ campsites: [], total: 68 });
      expect(past).not.toHaveProperty('next_offset');
      expect(past.notice).toBe('Offset 68 is past the end: 68 sites match.');
      expect(await noticeOf({ facility_ids: [ELIZABETH_FURNACE], offset: 1 })).toBe(
        'Offset 1 is past the end: 1 site matches.',
      );
    });
  });

  describe('facilities', () => {
    it('answers for the known one beside an unknown ID', async () => {
      const { data, text } = await find({ facility_ids: ['nope', ELIZABETH_FURNACE] });
      expect(data.campsites.map(({ facility_id }) => facility_id)).toEqual([ELIZABETH_FURNACE]);
      expect(data.per_facility).toEqual([
        { facility_id: 'nope', found: false, site_count: 0, matching: 0, unknown_fit: 0 },
        {
          facility_id: ELIZABETH_FURNACE,
          found: true,
          name: 'Elizabeth Furnace',
          site_count: 1,
          matching: 1,
          unknown_fit: 0,
        },
      ]);
      expect(text).toContain('- **Facility ID:** nope · **Found:** no · **Sites:** 0');
      expect(data.notice).toBe(
        'No facility has the ID nope; recreation_find_campgrounds returns the IDs to pass.',
      );
    });

    it('answers when every ID is unknown', async () => {
      const { data } = await find({ facility_ids: ['nope', 'nada', 'zilch'], rig: TRAILER_30 });
      expect(data).toMatchObject({ campsites: [], total: 0 });
      expect(data.per_facility.map(({ found }) => found)).toEqual([false, false, false]);
      expect(data.notice).toBe(
        'No facility has the ID nope, nada, or zilch; recreation_find_campgrounds returns the IDs to pass.',
      );
    });

    it('says that an ID is an area’s', async () => {
      const { data } = await find({ facility_ids: ['2739'] });
      expect(data.notice).toBe(
        'No facility has the ID 2739; recreation_find_campgrounds returns the IDs to pass. 2739 is an area_id.',
      );
    });

    it('says which publish no sites and where a person can look', async () => {
      const { data } = await find({ facility_ids: ['238992'] });
      expect(data.per_facility).toEqual([
        {
          facility_id: '238992',
          found: true,
          name: 'Big Creek Group Campground',
          site_count: 0,
          matching: 0,
          unknown_fit: 0,
        },
      ]);
      expect(data.notice).toBe(
        'RIDB publishes no individual sites for "Big Creek Group Campground" (238992); use its booking_url, https://www.recreation.gov/camping/poi/238992.',
      );
      const both = await noticeOf({ facility_ids: ['238992', '239049', LONG_MEADOW] });
      expect(both).toContain('no individual sites for "Big Creek Group Campground" (238992)');
      expect(both).toContain('no individual sites for "McCoy Creek Campground" (239049)');
      expect(both).not.toContain('Long Meadow');
    });
  });

  it.each<[reason: string, rig: unknown, message: string]>([
    ['rig_length_missing', { type: 'fifth_wheel' }, 'rig.type fifth_wheel needs rig.length_ft.'],
    [
      'combined_length_too_short',
      { ...TRAILER_30, combined_length_ft: 29.5 },
      'rig.combined_length_ft (29.5) is shorter than rig.length_ft (30).',
    ],
  ])('fails with %s and its recovery', async (reason, rig, message) => {
    const failure = await fail(findCampsitesTool, { facility_ids: [LOOK_ROCK], rig });
    const recovery = recoveryOf(findCampsitesTool, reason);
    expect(failure.data).toMatchObject({ reason, recovery: { hint: recovery } });
    expect(failure.message).toBe(message);
    expect(failure.text).toContain(recovery);
  });

  it('takes up to 10 distinct facility IDs', async () => {
    const { data } = await find({ facility_ids: [...ALL, LOOK_ROCK, ' '] });
    expect(data.per_facility).toHaveLength(10);
    const { code, message } = await fail(findCampsitesTool, { facility_ids: [...ALL, '238992'] });
    expect(code).toBe(-32602);
    expect(message).toContain('facility_ids');
  });

  describe('notices', () => {
    it.each<[what: string, input: Input, notice: string]>([
      [
        'one site behind a filter',
        { facility_ids: [ELIZABETH_FURNACE], hookups: ['electric'] },
        'No site matched. Without hookups, 1 matches.',
      ],
      [
        'many sites behind a filter',
        { facility_ids: [LOOK_ROCK], hookups: ['sewer'], min_people: 6 },
        'No site matched. Without hookups, 65 match.',
      ],
      [
        'no single filter to blame',
        { facility_ids: [LOOK_ROCK], hookups: ['sewer'], min_people: 100 },
        'No site matched. Dropping any one filter still leaves none.',
      ],
      [
        'one site of the other usage',
        { facility_ids: [MICHIGAN_VALLEY], min_people: 101, usage: 'overnight' },
        'No site matched. Without min_people, 4 match. Only overnight sites were searched; with usage: any, 1 site matches.',
      ],
      [
        'many sites of the other usage',
        { facility_ids: [WILDERNESS_ROAD], usage: 'day' },
        'No site matched. Only day-use sites were searched; with usage: any, 45 sites match.',
      ],
    ])('explain %s', async (_what, input, notice) => {
      expect(await noticeOf(input)).toContain(notice);
    });

    it.each<Input>([
      { facility_ids: [LOOK_ROCK], hookups: ['sewer'] },
      { facility_ids: [MICHIGAN_VALLEY], loop: 'A', min_people: 9 },
      {
        facility_ids: ALL,
        rig: TRAILER_30,
        min_people: 60,
        hookups: ['electric'],
        usage: 'overnight',
      },
      { facility_ids: [WILDERNESS_ROAD], rig: TRAILER_30, fits: ['yes'], hookups: ['sewer'] },
      { facility_ids: ALL, site_types: ['cabin'], usage: 'day' },
      { facility_ids: [LOOK_ROCK], driveway_entry: ['pull_through'], hookups: ['sewer'] },
      { facility_ids: ALL, driveway_entry: ['parallel'], water_proximity: ['springs'] },
    ])('promise as many as come back without the filter they name: %j', async (input) => {
      const [, filter = '', count] = /Without (\w+), (\d+) match/.exec(await noticeOf(input)) ?? [];
      expect(Object.keys(input)).toContain(filter);
      const { [filter as keyof Filters]: _, ...without } = input;
      expect((await find(without)).data.total).toBe(Number(count));
    });

    it.each<[count: string, input: Input, sentence: string | undefined]>([
      ['none', { facility_ids: [PINEGROVE], min_people: 8 }, undefined],
      ['one', { facility_ids: [LONG_MEADOW], min_people: 1 }, '1 site by min_people'],
      ['many', { facility_ids: [LOOK_ROCK], min_people: 6 }, '3 sites by min_people'],
      ['many, pets', { facility_ids: [LOOK_ROCK], pets_allowed: true }, '7 sites by pets_allowed'],
      // A site that says it has no water is a no; four don't say.
      ['many, hookups', { facility_ids: [LOOK_ROCK], hookups: ['water'] }, '4 sites by hookups'],
      [
        'with a rig, those whose verdict was asked for',
        { facility_ids: [LOOK_ROCK], min_people: 6, rig: TRAILER_30 },
        '3 sites by min_people',
      ],
      [
        'with a rig, none of them confirmed',
        { facility_ids: [LOOK_ROCK], min_people: 6, rig: TRAILER_30, fits: ['yes'] },
        undefined,
      ],
      [
        'one filter each, and both',
        {
          facility_ids: [COURT_SHERIFF, EARL_COOK, LOOK_ROCK],
          driveway_entry: ['back_in'],
          water_proximity: ['lakefront'],
        },
        '2 sites by driveway_entry, 32 sites by water_proximity, and 14 sites by more than one filter',
      ],
      [
        'nothing but silence on both',
        {
          facility_ids: [LONG_MEADOW],
          driveway_entry: ['back_in'],
          water_proximity: ['lakefront'],
        },
        '1 site by more than one filter',
      ],
      [
        'silence on both beside a rig that is ruled out',
        {
          facility_ids: [LOOK_ROCK],
          driveway_entry: ['back_in'],
          water_proximity: ['lakefront'],
          rig: { type: 'trailer', length_ft: 200 },
          fits: ['yes'],
        },
        undefined,
      ],
    ])('count the sites that don’t state a value: %s', async (_count, input, sentence) => {
      const notice = await noticeOf(input);
      const start = "Otherwise matching sites left out because RIDB doesn't state the value: ";
      if (sentence) expect(notice).toContain(`${start}${sentence}.`);
      else expect(notice).not.toContain('Otherwise matching');
    });

    it.each<[count: string, id: string, sentence: string | undefined]>([
      ['none', MICHIGAN_VALLEY, undefined],
      ['one', LOOK_ROCK, '1 matching site is marked accessible only by a flag'],
      ['many', PINEGROVE, '4 matching sites are marked accessible only by a flag'],
    ])('count the sites marked accessible only by the flag: %s', async (_count, id, sentence) => {
      const { data } = await find({ facility_ids: [id], accessible: true });
      expect(data.total).toBeGreaterThan(0);
      if (sentence) expect(data.notice).toContain(sentence);
      else expect(data).not.toHaveProperty('notice');
      // Nothing to confirm when the filter asks for the unmarked ones.
      expect(await noticeOf({ facility_ids: [id], accessible: false })).toBe('');
    });

    it.each<[what: string, input: Input, notice: string]>([
      [
        'one ruled out',
        { facility_ids: [ELIZABETH_FURNACE], rig: { type: 'motorhome', length_ft: 40 } },
        'No site is confirmed for a 40 ft motorhome: 1 is no. The longest limit these sites publish is 33 ft. Repeat with fits: [no] for the reason at each.',
      ],
      [
        'one unsettled and no limit anywhere',
        { facility_ids: [LONG_MEADOW], rig: TRAILER_30 },
        'No site is confirmed for a 30 ft trailer: 1 is unknown. Fit compares',
      ],
      [
        'a tent, which no length limit describes',
        { facility_ids: [LOOK_ROCK], rig: { type: 'tent' }, site_types: ['rv'] },
        'No site is confirmed for a tent: 4 are no. Repeat with fits: [no] for the reason at each.',
      ],
      [
        'confirmed sites the caller left out',
        { facility_ids: [LOOK_ROCK], rig: TRAILER_30, fits: ['no'] },
        'For a 30 ft trailer, 2 are yes, 14 are unknown, and 52 are no. The longest limit these sites publish for the rig alone is 34 ft. Where only a maximum vehicle length is published, which counts the tow vehicle too, the longest is 48 ft. Repeat with fits: [yes, unknown] for the reason at each.',
      ],
    ])('sum up the verdicts: %s', async (_what, input, notice) => {
      expect(await noticeOf(input)).toContain(notice);
    });

    it('say what a verdict covers, and what a yes leaves out for a towed rig', async () => {
      const alone = 'A yes is for the trailer alone. Compare driveway_ft, or pass';
      const scope = "Fit compares each site's published numbers. Road, height, and campground-wide";
      const at = (id: string, rig: Input['rig']) => noticeOf({ facility_ids: [id], rig });
      const towed = await at(PINEGROVE, TRAILER_30);
      expect(towed).toContain(alone);
      expect(towed).toContain(scope);
      for (const notice of [
        await at(WILDERNESS_ROAD, { ...TRAILER_30, combined_length_ft: 50 }),
        await at(PINEGROVE, { type: 'motorhome', length_ft: 30 }),
        await at(LONG_MEADOW, TRAILER_30),
      ]) {
        expect(notice).not.toContain(alone);
        expect(notice).toContain(scope);
      }
    });
  });

  // Last, since they change the page lists and the clock the suite runs on.
  describe('page lists', () => {
    const urls = async (id: string) =>
      (await find({ facility_ids: [id] })).data.campsites.map(({ booking_url }) => booking_url);

    it('decide a site’s page by its campground’s', async () => {
      const page = 'https://www.recreation.gov/camping/campsites/10158476';
      expect(await urls(ELIZABETH_FURNACE)).toEqual([page]);
      publishPages(directory.mirrorDir, PAGES);
      expect(await urls(ELIZABETH_FURNACE)).toEqual([page]);
      expect((await find({ facility_ids: [EARL_COOK] })).data.sitemap_date).toBe('2026-12-22');
      publishPages(directory.mirrorDir, {
        ...PAGES,
        '/campground/sitemap1.xml.gz': ['/camping/campgrounds/232147'],
      });
      expect(await urls(ELIZABETH_FURNACE)).toEqual([undefined]);
      const { data } = await find({ facility_ids: [PINEGROVE, ELIZABETH_FURNACE, '0'] });
      expect(data.per_facility.map(({ listed }) => listed)).toEqual([true, false, undefined]);
      // The same holds for a site reached by its own ID.
      const site = (await find({ campsite_ids: ['10158476', '53617'] })).data;
      expect(site.per_facility.map(({ listed }) => listed)).toEqual([false, true]);
      expect(site.campsites.map(({ booking_url }) => booking_url)).toEqual([
        undefined,
        'https://www.recreation.gov/camping/campsites/53617',
      ]);
      // Its page answers 404 when it has none, so the notice offers no link.
      expect(await noticeOf({ facility_ids: ['238992'] })).toBe(
        'RIDB publishes no individual sites for "Big Creek Group Campground" (238992).',
      );
    });

    it('say when the directory is over 7 days old, and not at 7', async () => {
      const at = async (time: string) => {
        vi.setSystemTime(new Date(time));
        return noticeOf({ facility_ids: [ELIZABETH_FURNACE] });
      };
      expect(await at('2026-12-28T23:59:59Z')).toBe('');
      expect(await at('2026-12-29T00:00:00Z')).toBe(
        'This directory is 8 days old, so recent changes may be missing.',
      );
      vi.setSystemTime(NOW);
    });
  });
});

describe('recreation_find_campsites over made-up sites', () => {
  /** Sites named from `count` down to 1, so their order is never the stored one. */
  const numbered = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i}`, name: String(count - i) }));
  const MARKUP = '*7* | [x](https://example.org) <b>';
  const NOTE = 'Two\nlines, `code` and [link](https://example.org)';
  /** Loops as RIDB types them: runs of spaces, two letter cases, quotes, and one longer than a notice prints. */
  const LONG_LOOP = `Lake ${'Cove and Point '.repeat(6)}End`;
  const LOOPS = [
    'POINT  PARK',
    'A      - 4 Day  Purchase',
    'Loop 2 Meadow',
    'Loop 2 MEADOW',
    'Loop 2 MEADOW',
    'The "Upper" Loop',
    LONG_LOOP,
    'Plain',
  ];
  useDirectory(
    addCampgrounds([
      { id: 'five00', name: 'Five Hundred', sites: numbered('a', 500) },
      { id: 'five01', name: 'Five Hundred One', sites: numbered('b', 501) },
      {
        id: 'order',
        name: 'Order',
        sites: [
          { id: 't10', name: 'Twin' },
          { id: 't2', name: 'Twin' },
          { id: 'o1', name: 'A10' },
          { id: 'o2', name: 'a2' },
          { id: 'o3', name: '10' },
          { id: 'o4', name: '2' },
          { id: 'o5', name: '1', loop: 'Loop 10' },
          { id: 'o6', name: '9', loop: 'loop 2' },
        ],
      },
      {
        id: 'text',
        name: 'Text',
        sites: [
          { id: 'x1', name: MARKUP, loop: 'Loop *A*', attributes: { 'Note | 1': NOTE } },
          { id: 'x2', name: 'Bare', loop: 'Loop B' },
        ],
      },
      {
        id: 'river',
        name: 'River Permit',
        type: 'Permit',
        // The second one's ID is also a facility's.
        sites: [
          { id: 'r1', name: 'Launch', type: 'Zone' },
          { id: 'mixed', name: 'Wilderness', type: 'Zone' },
        ],
      },
      {
        id: 'amps',
        name: 'Amps',
        sites: [
          { id: 'p1', name: '1', type: 'STANDARD ELECTRIC' },
          {
            id: 'p2',
            name: '2',
            type: 'STANDARD ELECTRIC',
            attributes: { 'Electricity Hookup': '30' },
          },
        ],
      },
      {
        id: 'loops',
        name: 'Loops',
        sites: LOOPS.map((loop, i) => ({ id: `l${i}`, name: String(i), loop })),
      },
      {
        id: 'mixed',
        name: 'Camp and Picnic',
        sites: [
          { id: 'm1', name: '1', equipment: { Trailer: 40 } },
          { id: 'm2', name: '2', type: 'PICNIC', use: 'Day', equipment: { Trailer: 40 } },
        ],
      },
    ]),
  );

  it('returns 500 rows at the cap and the 501st on the next page', async () => {
    const all = (await find({ facility_ids: ['five00'], limit: 500 })).data;
    expect(all.campsites).toHaveLength(500);
    expect(all).not.toHaveProperty('next_offset');
    expect(all).not.toHaveProperty('notice');

    const first = (await find({ facility_ids: ['five01'], limit: 500 })).data;
    expect(first.campsites).toHaveLength(500);
    expect(first).toMatchObject({ total: 501, next_offset: 500 });
    expect(first).not.toHaveProperty('notice');
    const rest = (await find({ facility_ids: ['five01'], limit: 500, offset: 500 })).data;
    expect(rest.campsites.map(({ name }) => name)).toEqual(['501']);
    expect(rest).not.toHaveProperty('next_offset');
  });

  it('lowers a limit above the cap and says so', async () => {
    const { data } = await find({ facility_ids: ['five01'], limit: 501 });
    expect(data.campsites).toHaveLength(500);
    expect(data.next_offset).toBe(500);
    expect(data.notice).toBe('The limit of 501 was lowered to 500, the most one call returns.');
  });

  it('orders by loop, then name, then ID, with digits as numbers', async () => {
    const { data } = await find({ facility_ids: ['order'] });
    expect(data.campsites.map(({ campsite_id }) => campsite_id)).toEqual([
      'o4',
      'o3',
      'o2',
      'o1',
      't2',
      't10',
      'o6',
      'o5',
    ]);
  });

  it('keeps upstream text that looks like Markdown on both surfaces', async () => {
    const { data, text } = await find({ facility_ids: ['text'], include: ['attributes'] });
    expect(data.campsites[0]).toMatchObject({
      name: MARKUP,
      loop: 'Loop *A*',
      attributes: { 'Note | 1': NOTE },
    });
    expect(text).not.toMatch(/[^\\]\[(?:x|link)[^\\]\(/);
    expect(text).not.toMatch(/[^\\]<b>/);
    // No attributes is an answer too, once they were asked for.
    expect(data.campsites[1]?.attributes).toEqual({});
    expect(factsOf(records(text)[1] ?? '').Attributes).toBe('none');
  });

  describe('a loop RIDB types untidily', () => {
    const inLoop = async (loop: string) => (await find({ facility_ids: ['loops'], loop })).data;
    /** The loop names a notice prints, without the quotation marks around them. */
    const printedLoops = async () => {
      const { notice = '' } = await inLoop('nowhere');
      const list = /the loops are (.+)\.$/.exec(notice)?.[1] ?? '';
      return [...list.matchAll(/"([^"]+)"/g)].map(([, name = '']) => name);
    };

    it.each([
      ['POINT  PARK', ['l0']],
      ['A      - 4 Day  Purchase', ['l1']],
      ['Loop 2 MEADOW', ['l2', 'l3', 'l4']],
      ['The "Upper" Loop', ['l5']],
      [LONG_LOOP, ['l6']],
      ['Plain', ['l7']],
    ])('returns its sites for the published name %j', async (loop, ids) => {
      const { campsites, total } = await inLoop(loop);
      expect(campsites.map(({ campsite_id }) => campsite_id)).toEqual(ids);
      expect(total).toBe(ids.length);
      expect(campsites[0]?.loop?.toLowerCase()).toBe(loop.toLowerCase());
    });

    it('is listed once, by a name that brings back all of its sites', async () => {
      const printed = await printedLoops();
      expect(printed).toEqual([
        'A - 4 Day Purchase',
        'Lake Cove and Point Cove and Point Cove and Point Cove and Point Cove and Point…',
        // The spelling more of its sites have.
        'Loop 2 MEADOW',
        'Plain',
        'POINT PARK',
        "The 'Upper' Loop",
      ]);
      const counts = [];
      for (const loop of printed) counts.push((await inLoop(loop)).total);
      expect(counts).toEqual([1, 1, 3, 1, 1, 1]);
    });

    it('is still compared by its whole name', async () => {
      for (const loop of ['POINT', 'POINTPARK', 'Loop 2', 'Lake Cove and Point', 'Upper Loop']) {
        const { notice, total } = await inLoop(loop);
        expect([loop, total]).toEqual([loop, 0]);
        expect(notice).toContain(`No loop is named "${loop}"`);
      }
    });
  });

  it('says that a match for a rig is a day-use site, which the campground finder leaves out', async () => {
    const DAY_USE =
      '1 of the matches is a day-use site, not for an overnight stay; usage: overnight leaves it out.';
    const input = { facility_ids: ['mixed'], rig: { type: 'trailer', length_ft: 30 } } as const;
    const { data } = await find(input);
    expect(data.campsites.map(({ fit, usage }) => [usage, fit])).toEqual([
      ['overnight', 'yes'],
      ['day', 'yes'],
    ]);
    expect(data.notice).toContain(DAY_USE);
    expect((await find({ facility_ids: ['mixed'] })).data.notice).toBe(DAY_USE);

    const overnight = (await find({ ...input, usage: 'overnight' })).data;
    expect(overnight.total).toBe(1);
    expect(overnight.notice).not.toContain('day-use');
    expect((await find({ facility_ids: ['mixed'], usage: 'day' })).data).not.toHaveProperty(
      'notice',
    );
  });

  it('lists the sites of a permit', async () => {
    const { data } = await find({ facility_ids: ['river'] });
    expect(data.campsites).toEqual([
      expect.objectContaining({ campsite_id: 'r1', site_type: 'zone' }),
      expect.objectContaining({ campsite_id: 'mixed', site_type: 'zone' }),
    ]);
  });

  it('reads an ID that is both a site’s and a facility’s as each input’s own kind', async () => {
    const site = (await find({ campsite_ids: ['mixed'] })).data;
    expect(site.campsites.map(({ name }) => name)).toEqual(['Wilderness']);
    expect(site.per_facility).toMatchObject([{ facility_id: 'river', found: true }]);
    expect(site).not.toHaveProperty('notice');
    const facility = (await find({ facility_ids: ['mixed'], usage: 'overnight' })).data;
    expect(facility.campsites.map(({ campsite_id }) => campsite_id)).toEqual(['m1']);
    // Named once each way, it is a site at the river, not one at the campground.
    const both = (await find({ campsite_ids: ['mixed'], facility_ids: ['mixed'] })).data;
    expect(both.total).toBe(0);
    expect(both.notice).toBe(
      'Sites asked for that are not at a facility in facility_ids: mixed (facility river).',
    );
  });

  it('takes back every site of a full page, and no more than that', async () => {
    const page = (await find({ facility_ids: ['five01'], limit: 500 })).data;
    const campsite_ids = page.campsites.map(({ campsite_id }) => campsite_id);
    const again = (await find({ campsite_ids, limit: 500 })).data;
    expect(again.campsites).toEqual(page.campsites);
    expect(again).not.toHaveProperty('next_offset');
    const { code, message } = await fail(findCampsitesTool, {
      campsite_ids: [...campsite_ids, 'r1'],
    });
    expect(code).toBe(-32602);
    expect(message).toContain('campsite_ids');
  });

  it('counts an electric site that publishes no amps', async () => {
    const { data } = await find({ facility_ids: ['amps'], min_amps: 30 });
    expect(data.campsites.map(({ campsite_id }) => campsite_id)).toEqual(['p2']);
    expect(data.notice).toBe(
      "Otherwise matching sites left out because RIDB doesn't state the value: 1 site by min_amps.",
    );
  });
});

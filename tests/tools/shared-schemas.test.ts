/**
 * @fileoverview Tests for the inputs the tools share, as the values models and
 * form clients send them: blank, padded, repeated, numbers for text, and arrays
 * as JSON strings.
 * @module tests/tools/shared-schemas.test
 */

import { type AnyToolDefinition, z } from '@cyanheads/mcp-ts-core';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it, vi } from 'vitest';
import {
  applyIdCap,
  choice,
  choiceList,
  idList,
  monthList,
  nearSchema,
  optionalId,
  optionalText,
  siteFilterInputs,
  toRig,
} from '@/mcp-server/tools/definitions/_shared-schemas.js';
import { findCampgroundsTool } from '@/mcp-server/tools/definitions/find-campgrounds.tool.js';
import { findCampsitesTool } from '@/mcp-server/tools/definitions/find-campsites.tool.js';
import { findPermitEntriesTool } from '@/mcp-server/tools/definitions/find-permit-entries.tool.js';
import { findToursTool } from '@/mcp-server/tools/definitions/find-tours.tool.js';
import { allToolDefinitions } from '@/mcp-server/tools/definitions/index.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { call, fail, useDirectory } from './harness.js';

const accepts = (schema: z.ZodType, value: unknown) => schema.safeParse(value).success;

describe('idList', () => {
  const upToThree = idList(1, 3, 'IDs.');
  const optional = idList(0, 3, 'IDs.');

  it.each<[what: string, sent: unknown, ids: string[]]>([
    ['padded IDs', [' 1 ', '2\n'], ['1', '2']],
    ['blanks among IDs', ['1', '', '  '], ['1']],
    ['repeats, by what they come to', ['1', 1, ' 1'], ['1']],
    ['numbers', [232147, 7], ['232147', '7']],
    ['one ID on its own', '1', ['1']],
    ['one number on its own', 1, ['1']],
    ['the largest whole number JSON keeps', [Number.MAX_SAFE_INTEGER], ['9007199254740991']],
    ['more than one call reads', ['1', '2', '3', '4'], ['1', '2', '3', '4']],
    ['IDs that aren’t numbers', ['AP22173', 'a-b'], ['AP22173', 'a-b']],
  ])('reads %s', (_what, sent, ids) => {
    expect(upToThree.parse(sent)).toEqual(ids);
  });

  it.each<[what: string, sent: unknown]>([
    ['nothing', undefined],
    ['an empty list', []],
    ['only blanks', ['', ' ']],
    ['a number too large to be exact', [Number.MAX_SAFE_INTEGER + 1]],
    ['part of a number', [1.5]],
    ['an object', [{ id: '1' }]],
    ['null', [null]],
  ])('refuses %s', (_what, sent) => {
    expect(accepts(upToThree, sent)).toBe(false);
  });

  it('is empty when it is optional and holds none', () => {
    for (const sent of [undefined, [], [''], ' ']) expect(optional.parse(sent)).toEqual([]);
  });
});

describe('applyIdCap', () => {
  it('reads every ID up to the cap, and says nothing', () => {
    for (const ids of [[], ['1'], ['1', '2', '3']]) {
      const ctx = createMockContext();
      const info = vi.spyOn(ctx.log, 'info');
      expect(applyIdCap(ctx, 'facility_ids', ids, 3)).toEqual({ ids, unread: [], notices: [] });
      expect(info).not.toHaveBeenCalled();
    }
  });

  it('reads the first IDs of a longer list, in order, and names every other one', () => {
    const ctx = createMockContext();
    const info = vi.spyOn(ctx.log, 'info');
    expect(applyIdCap(ctx, 'facility_ids', ['9', 'AP7', '5', '3', '1'], 2)).toEqual({
      ids: ['9', 'AP7'],
      unread: ['5', '3', '1'],
      notices: [
        'The first 2 of 5 facility_ids were read. Pass the other 3 in another call: 5, 3, 1.',
      ],
    });
    expect(info).toHaveBeenCalledExactlyOnceWith('Cut a list of IDs.', {
      input: 'facility_ids',
      requested: 5,
      applied: 2,
    });
  });

  it('counts past a thousand and a single one left as a sentence does', () => {
    const ids = Array.from({ length: 1501 }, (_, index) => String(index));
    const { notices, unread } = applyIdCap(createMockContext(), 'campsite_ids', ids, 1500);
    expect(unread).toEqual(['1500']);
    expect(notices).toEqual([
      'The first 1,500 of 1,501 campsite_ids were read. Pass the other one in another call: 1500.',
    ]);
  });
});

describe('text and choices', () => {
  it('trims text, and reads a blank as unset', () => {
    const text = optionalText('Text.');
    expect(text.parse('  Loop A ')).toBe('Loop A');
    for (const blank of ['', ' \n', undefined]) expect(text.parse(blank)).toBeUndefined();
    expect(accepts(text, 5)).toBe(false);
  });

  it('takes a number for an ID', () => {
    const id = optionalId('ID.');
    expect(id.parse(1092)).toBe('1092');
    expect(id.parse(' 1092 ')).toBe('1092');
    expect(id.parse('')).toBeUndefined();
  });

  it('folds case, spaces, and hyphens in a choice', () => {
    const types = choiceList(['tent_only', 'walk_in'], 'Types.');
    expect(types.parse(['Tent Only', 'tent-only', ' TENT_ONLY ', 'walk - in', ''])).toEqual([
      'tent_only',
      'walk_in',
    ]);
    expect(types.parse('Walk-In')).toEqual(['walk_in']);
    for (const none of [undefined, [], ['', ' ']]) expect(types.parse(none)).toEqual([]);
    expect(accepts(types, ['tent_only', 'cave'])).toBe(false);

    const usage = choice(['overnight', 'day'], 'overnight', 'Usage.');
    expect(usage.parse(' DAY ')).toBe('day');
    for (const blank of [undefined, '']) expect(usage.parse(blank)).toBe('overnight');
    expect(accepts(usage, 'night')).toBe(false);
  });

  it('reads months from 1 to 12, as text or numbers', () => {
    const months = monthList('Months.');
    expect(months.parse([7, '7', ' 08 ', ''])).toEqual([7, 8]);
    expect(months.parse(12)).toEqual([12]);
    expect(months.parse(undefined)).toEqual([]);
    for (const bad of [0, 13, 'July', 7.5]) expect(accepts(months, [bad])).toBe(false);
  });
});

describe('near', () => {
  const at = (fields: object) => accepts(nearSchema, { latitude: 35, longitude: -111, ...fields });

  it('defaults to 50 miles and stays on the globe', () => {
    expect(nearSchema.parse({ latitude: 35, longitude: -111 })?.radius_miles).toBe(50);
    for (const latitude of [90, -90]) expect(at({ latitude })).toBe(true);
    for (const longitude of [180, -180]) expect(at({ longitude })).toBe(true);
    for (const latitude of [90.01, -90.01]) expect(at({ latitude })).toBe(false);
    for (const longitude of [180.01, -180.01]) expect(at({ longitude })).toBe(false);
    expect(at({ radius_miles: 0.1 })).toBe(true);
    for (const radius_miles of [0, -5, Number.POSITIVE_INFINITY]) {
      expect(at({ radius_miles })).toBe(false);
    }
  });

  it('needs both coordinates', () => {
    expect(accepts(nearSchema, { latitude: 35 })).toBe(false);
    expect(accepts(nearSchema, undefined)).toBe(true);
  });
});

describe('site filters', () => {
  const site = z.object(siteFilterInputs);

  it('takes the amperages sites have', () => {
    for (const min_amps of [15, 20, 30, 50]) expect(accepts(site, { min_amps })).toBe(true);
    for (const min_amps of [0, 25, 100]) expect(accepts(site, { min_amps })).toBe(false);
  });

  it.each(['min_people', 'party_size'])('takes whole numbers from 1 for %s', (key) => {
    for (const value of [1, 200]) expect(accepts(site, { [key]: value })).toBe(true);
    for (const value of [0, -1, 2.5]) expect(accepts(site, { [key]: value })).toBe(false);
  });

  it('takes a rig of a known type with lengths above 0', () => {
    expect(accepts(site, { rig: { type: 'van', length_ft: 18.5 } })).toBe(true);
    for (const rig of [
      { type: 'boat', length_ft: 20 },
      { type: 'van', length_ft: 0 },
      { type: 'van', length_ft: 20, combined_length_ft: -1 },
      { length_ft: 20 },
    ]) {
      expect(accepts(site, { rig })).toBe(false);
    }
  });
});

describe('toRig', () => {
  const reasonFor = (rig: Parameters<typeof toRig>[0]) => {
    try {
      toRig(rig);
    } catch (error) {
      return (error as { data?: { reason?: string } }).data?.reason;
    }
    return;
  };

  it('needs a length for every type but a tent', () => {
    expect(toRig(undefined)).toBeUndefined();
    expect(toRig({ type: 'tent' })).toEqual({ type: 'tent' });
    for (const type of [
      'van',
      'truck_camper',
      'popup',
      'trailer',
      'fifth_wheel',
      'motorhome',
    ] as const) {
      expect(reasonFor({ type })).toBe('rig_length_missing');
      expect(reasonFor({ type, combined_length_ft: 40 })).toBe('rig_length_missing');
      expect(toRig({ type, length_ft: 20 })).toEqual({ type, lengthFt: 20 });
    }
  });

  it('takes a hitched length no shorter than the rig', () => {
    const rig = { type: 'trailer', length_ft: 30 } as const;
    expect(toRig({ ...rig, combined_length_ft: 30 })).toEqual({
      type: 'trailer',
      lengthFt: 30,
      combinedFt: 30,
    });
    expect(reasonFor({ ...rig, combined_length_ft: 29.9 })).toBe('combined_length_too_short');
  });

  it('leaves a hitched length out of a tent, whatever it is', () => {
    for (const combined_length_ft of [30, 5]) {
      expect(toRig({ type: 'tent', length_ft: 10, combined_length_ft })).toEqual({
        type: 'tent',
        lengthFt: 10,
      });
    }
  });
});

describe('through a tool', () => {
  useDirectory();
  const LOOK_ROCK = '10207636';

  it.each<[what: string, facility_ids: unknown]>([
    ['a JSON string of text', '["10207636","258617"]'],
    ['a JSON string of numbers', '[10207636, 258617]'],
    ['numbers', [10207636, 258617]],
    ['a padded JSON string with a blank and a repeat', ' ["10207636", "", " 258617 ", 258617] '],
  ])('reads IDs sent as %s', async (_what, facility_ids) => {
    const { data } = await call(findCampsitesTool, { facility_ids } as never);
    expect(data.per_facility.map(({ facility_id, found }) => [facility_id, found])).toEqual([
      [LOOK_ROCK, true],
      ['258617', true],
    ]);
  });

  it('treats a form’s untouched numbers, switches, and objects as unset', async () => {
    const { data } = await call(findCampgroundsTool, {
      near: { latitude: '', longitude: ' ', radius_miles: '' },
      rig: { type: '', length_ft: '', combined_length_ft: '' },
      min_amps: '',
      min_people: '',
      party_size: ' ',
      accessible: '',
      pets_allowed: '',
      reservable: '',
      include_unknown_fit: '',
      include_unlisted: '',
      limit: '',
      offset: '',
    } as never);
    expect(data.total).toBe(11);
    expect(data.applied_filters).toEqual({ usage: 'overnight' });

    const tours = await call(findToursTool, {
      max_minutes: '',
      max_distance_miles: '',
      max_steps: '',
      accessible: '',
    } as never);
    expect(tours.data.total).toBeGreaterThan(0);
    expect(tours.data.applied_filters).toEqual({});
  });

  it('keeps what a half-filled object says, and still refuses one that says too little', async () => {
    const rig = { type: 'trailer', length_ft: 30, combined_length_ft: '' };
    const { data } = await call(findCampgroundsTool, { rig } as never);
    expect(data.applied_filters?.rig).toEqual({ type: 'trailer', length_ft: 30 });
    for (const input of [
      { near: { latitude: 35, longitude: '' } },
      { rig: { type: '', length_ft: 30 } },
    ]) {
      expect((await fail(findCampgroundsTool, input)).data.reason).toBe('invalid_arguments');
    }
  });

  it('says what to send when an object comes as text or a list', async () => {
    for (const [input, advice] of [
      [{ near: 'Moab, UT' }, 'near: Send an object of coordinates, such as {"latitude": 35.2'],
      [{ rig: '30 ft trailer' }, 'rig: Send an object, such as {"type": "trailer"'],
      [{ rig: [30] }, 'rig: Send an object, such as {"type": "trailer"'],
      [{ near: { lat: 35, latitude: 35, longitude: -111 } }, 'near: Unrecognized key: "lat"'],
    ] as const) {
      const error = await fail(findCampgroundsTool, input as never);
      expect(error.data.reason).toBe('invalid_arguments');
      expect(error.message).toContain(advice);
    }
  });

  it('reads numbers and switches sent as text', async () => {
    const { data } = await call(findCampgroundsTool, {
      near: { latitude: '35.1983', longitude: '-111.6513', radius_miles: '60' },
      rig: { type: 'fifth wheel', length_ft: '38' },
      min_amps: '15',
      min_people: '4',
      party_size: '03',
      pets_allowed: 'true',
      include_unknown_fit: 'false',
      limit: '5',
      offset: '0',
    } as never);
    expect(data.applied_filters).toMatchObject({
      near: { latitude: 35.1983, longitude: -111.6513, radius_miles: 60 },
      rig: { type: 'fifth_wheel', length_ft: 38 },
      min_amps: 15,
      min_people: 4,
      party_size: 3,
      pets_allowed: true,
    });
    expect(data.applied_filters).not.toHaveProperty('include_unknown_fit');
  });

  it('says what a number or a switch takes when it can read neither', async () => {
    const whole = 'Must be a whole number.';
    const flag = 'Must be true or false.';
    for (const [tool, input, advice] of [
      [findCampgroundsTool, { min_people: 'four' }, `min_people: ${whole}`],
      [findCampgroundsTool, { party_size: '2.5' }, `party_size: ${whole}`],
      [findCampgroundsTool, { limit: '2.5' }, `limit: ${whole}`],
      [findCampgroundsTool, { offset: true }, `offset: ${whole}`],
      [findCampgroundsTool, { accessible: 'yes' }, `accessible: ${flag}`],
      [findCampgroundsTool, { include_unlisted: '1' }, `include_unlisted: ${flag}`],
      [findToursTool, { max_distance_miles: 'short' }, 'max_distance_miles: Must be a number.'],
    ] as const) {
      const error = await fail(tool as typeof findCampgroundsTool, input as never);
      expect(error.data.reason).toBe('invalid_arguments');
      expect(error.message).toContain(advice);
    }
  });

  it('names the range when a number is outside it', async () => {
    for (const [tool, input, range] of [
      [findCampgroundsTool, { limit: 0 }, 'limit: Too small: expected number to be >=1'],
      [findCampgroundsTool, { limit: '-3' }, 'limit: Too small: expected number to be >=1'],
      [findCampgroundsTool, { offset: -1 }, 'offset: Too small: expected number to be >=0'],
      [findCampgroundsTool, { min_people: 0 }, 'min_people: Too small: expected number to be >=1'],
      [findCampgroundsTool, { party_size: 0 }, 'party_size: Too small: expected number to be >=1'],
      [
        findToursTool,
        { max_distance_miles: -1 },
        'max_distance_miles: Too small: expected number to be >=0',
      ],
    ] as const) {
      const error = await fail(tool as typeof findCampgroundsTool, input as never);
      expect(error.data.reason).toBe('invalid_arguments');
      expect(error.message).toContain(range);
      expect(error.message).not.toContain('Must be');
    }
  });

  it('folds a reference topic like any other choice', async () => {
    const { data } = await call(listReferenceTool, { topic: 'Facility Kinds' } as never);
    expect(data.topic).toBe('facility_kinds');
    expect(data.total).toBe(9);
  });

  it('reads choices sent as a JSON string', async () => {
    const input = { hookups: '["Electric","water"]', site_types: '["rv"]' };
    const { data } = await call(findCampgroundsTool, input as never);
    expect(data.applied_filters).toMatchObject({
      hookups: ['electric', 'water'],
      site_types: ['rv'],
    });
    expect(data.campgrounds.map(({ facility_id }) => facility_id)).toEqual([LOOK_ROCK]);
  });

  it('filters campgrounds by how a site is entered and the water it is on', async () => {
    const matching = async (input: object) => {
      const { data } = await call(findCampgroundsTool, { limit: 100, ...input } as never);
      return Object.fromEntries(
        data.campgrounds.map(({ facility_id, matching_sites }) => [facility_id, matching_sites]),
      );
    };
    expect(await matching({ driveway_entry: 'Pull-Through' })).toEqual({
      [LOOK_ROCK]: 8,
      '258617': 1,
      '232147': 23,
      '233552': 1,
      '10060971': 1,
    });
    // The two day-use shelters on a lake are left out by the default usage.
    expect(await matching({ water_proximity: ['Lakefront', 'springs'] })).toEqual({ '250001': 1 });
    expect(await matching({ water_proximity: ['lakefront'], usage: 'any' })).toEqual({
      '250001': 1,
      '10004589': 2,
    });
    const both = { driveway_entry: '["back in"]', water_proximity: '["lakefront"]' };
    expect(await matching(both)).toEqual({ '250001': 1 });
    const rig = { type: 'motorhome', length_ft: 30 };
    expect(await matching({ ...both, rig })).toEqual({ '250001': 1 });
    expect(await matching({ ...both, rig: { ...rig, length_ft: 41 } })).toEqual({});

    const { data } = await call(findCampgroundsTool, { ...both, rig } as never);
    expect(data.applied_filters).toMatchObject({
      driveway_entry: ['back_in'],
      water_proximity: ['lakefront'],
    });
    expect(data.notice).toMatch(/RIDB doesn't state the value: .*\d+ sites? by water_proximity/);
    const error = await fail(findCampgroundsTool, { water_proximity: ['bay'] });
    expect(error.data.reason).toBe('invalid_arguments');
  });

  it('treats a form’s untouched fields as unset', async () => {
    const blank = { query: '', state: ' ', agency: '', area_id: '', activity: '', usage: '' };
    const { data } = await call(findCampgroundsTool, {
      ...blank,
      hookups: [],
      site_types: [''],
      driveway_entry: '',
      water_proximity: [' '],
    } as never);
    expect(data.total).toBe(11);
    expect(data.applied_filters).toEqual({ usage: 'overnight' });
  });
});

describe('what a client is told', () => {
  /** The properties of a tool's published input schema. */
  const published = (input: z.ZodType) => {
    const { properties = {}, required = [] } = z.toJSONSchema(input, { io: 'input' });
    return { properties: properties as Record<string, Record<string, unknown>>, required };
  };

  it('requires only what a call can’t go without', () => {
    expect(published(findCampgroundsTool.input).required).toEqual([]);
    expect(published(findCampsitesTool.input).required).toEqual([]);
    expect(published(listReferenceTool.input).required).toEqual(['topic']);
  });

  it('publishes the bounds a caller can hit, and no maximum it would lower', () => {
    const { properties } = published(findCampsitesTool.input);
    for (const [ids, cap] of [
      [properties.facility_ids, 10],
      [properties.campsite_ids, 500],
    ] as const) {
      expect(ids).toMatchObject({ type: 'array', default: [] });
      expect(ids).not.toHaveProperty('maxItems');
      expect(ids?.description).toContain(`Up to ${cap} `);
    }
    expect(properties.limit).toMatchObject({ type: 'integer', minimum: 1, default: 25 });
    expect(properties.limit).not.toHaveProperty('maximum');
    expect(properties.offset).toMatchObject({ type: 'integer', minimum: 0, default: 0 });
    expect(properties.min_people).toMatchObject({ type: 'integer', minimum: 1 });
    expect(properties.party_size).toMatchObject({ type: 'integer', minimum: 1 });
    expect(published(listReferenceTool.input).properties.limit).toMatchObject({ default: 100 });
  });

  it('publishes a length for all text and every ID', () => {
    const lengths = (node: unknown): unknown[] => {
      if (typeof node !== 'object' || node === null) return [];
      const { enum: choices, maxLength, type } = node as Record<string, unknown>;
      return [
        ...(type === 'string' && choices === undefined ? [maxLength] : []),
        ...Object.values(node).flatMap(lengths),
      ];
    };
    const byTool = allToolDefinitions.map(({ input, name }): [string, unknown[]] => [
      name,
      lengths(published(input).properties),
    ]);
    expect(Object.fromEntries(byTool)).toEqual({
      recreation_find_campgrounds: [200, 200, 200, 64, 200],
      recreation_find_campsites: [64, 64, 200, 200],
      recreation_find_facilities: [200, 200, 200, 64, 200],
      recreation_get_facilities: [64],
      recreation_find_permit_entries: [64, 64, 200, 200],
      recreation_find_tours: [200, 200, 64, 64, 64, 200],
      recreation_find_areas: [200, 64, 200, 200, 200],
      recreation_get_booking_history: [64],
      recreation_list_reference: [200],
    });
  });
});

describe('text that is too long', () => {
  useDirectory();
  const LONG = 'pine '.repeat(200_000);

  it.each<[tool: AnyToolDefinition, input: Record<string, unknown>]>([
    [findCampgroundsTool, { query: LONG }],
    [findCampgroundsTool, { state: LONG }],
    [findCampgroundsTool, { agency: LONG }],
    [findCampgroundsTool, { activity: LONG }],
    [findCampgroundsTool, { area_id: LONG }],
    [findCampsitesTool, { facility_ids: ['10207636'], loop: LONG }],
    [findCampsitesTool, { facility_ids: ['10207636'], query: LONG }],
    [findCampsitesTool, { facility_ids: [LONG] }],
    [findCampsitesTool, { campsite_ids: [LONG] }],
    [findPermitEntriesTool, { entry_ids: [LONG] }],
    [findToursTool, { tour_ids: [LONG] }],
    [listReferenceTool, { topic: 'attributes', filter: LONG }],
  ])('is refused before anything is searched, and not sent back: %o', async (tool, input) => {
    const { data, text } = await fail(tool, input);
    expect(data.reason).toBe('invalid_arguments');
    expect(text.length).toBeLessThan(500);
  });

  it('is counted after the blanks around it are gone', async () => {
    const { data } = await call(findCampgroundsTool, {
      query: `${' '.repeat(300)}look rock${' '.repeat(300)}`,
    });
    expect(data.applied_filters?.query).toBe('look rock');
    expect(data.campgrounds[0]?.facility_id).toBe('10207636');
  });
});

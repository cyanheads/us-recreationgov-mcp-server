/**
 * @fileoverview Site labels and amenities in the facility index and scoped campsite search.
 * @module tests/tools/search-campsites.test
 */

import { expect, it } from 'vitest';
import { findCampgroundsTool } from '@/mcp-server/tools/definitions/find-campgrounds.tool.js';
import { findCampsitesTool } from '@/mcp-server/tools/definitions/find-campsites.tool.js';
import { findFacilitiesTool } from '@/mcp-server/tools/definitions/find-facilities.tool.js';
import { addCampgrounds, call, fail, useDirectory } from './harness.js';

const scope = { facility_ids: ['cliffs'], campsite_ids: [] };
const codes = ['A12', 'A012', 'A-12', 'A-012', 'A 12'];

useDirectory(
  addCampgrounds([
    {
      id: 'cliffs',
      name: 'Chalk Cliffs',
      sites: [
        {
          id: 'hut',
          name: 'Azure Tarn Cabin',
          loop: 'Bald  Eagle',
          attributes: {
            'ACCESSIBLE SHOWERS': 'Accessible Showers',
            'DUMP STATION': ' Y ',
            GRILLS: 'Yes',
            'NON-POTABLE WATER': 'Non-Potable Water',
            'PROPANE LANTERN (FUEL NOT PROVIDED)': 'Propane Lantern (Fuel Not Provided)',
            'KITCHEN (NO WATER)': 'Y',
            'Placed on Map': 'Placed on Map',
            'Base Number of People': 'Base Number of People',
            'Hike In Distance to Site': 'YES',
            'Site Rating': 'Yes',
            'Pets Allowed': 'Yes',
            'BOAT RAMP': 'No',
            ICE: 'N/A',
          },
        },
        { id: 'ridge', name: '018', loop: 'Bald Eagle', attributes: { GRILLS: 'No' } },
        { id: 'twelve', name: '012', loop: 'Lower Loop Sites 1-12 singles' },
        { id: 'six', name: '06', loop: 'Lower Loop Sites 1-12 singles' },
        { id: 'held', name: 'Hidden Bluff', type: 'MANAGEMENT', attributes: { MARINA: 'Y' } },
        { id: 'generic', name: 'Standard', loop: 'Scan and Pay' },
        { id: 'blank', name: '', loop: 'Loop A' },
        { id: 'number', name: 'SITE 001' },
        { id: 'two', name: '02', loop: 'C' },
        { id: 'numbered', name: '203', loop: 'Loop 2' },
        { id: 'suffix', name: '23-A' },
        ...[...codes, 'A1', 'A10', 'B1', '112', '120', '12A', 'GS-01', '004D'].map((name, i) => ({
          id: `code${i}`,
          name,
        })),
      ],
    },
    { id: 'exact', name: 'Azure Tarn Cabin' },
    {
      id: 'sections',
      name: 'Meadow',
      sites: [
        { id: 'alpha', name: '005', loop: 'Loop A' },
        { id: 'first', name: '01', loop: 'Main: Loop 2' },
        { id: 'second', name: '02', loop: 'Main: Loop 1' },
        { id: 'group', name: 'Group Loop 3', loop: 'Group' },
        { id: 'range', name: 'Loop B Sites 1-22', loop: 'Crescent' },
      ],
    },
  ]),
);

it('keeps the printed loop usable and preserves raw, conflicting site attributes', async () => {
  const { data } = await call(findCampsitesTool, {
    ...scope,
    loop: 'bald eagle',
    include: ['attributes'],
  });
  expect(data.campsites).toMatchObject([
    {
      campsite_id: 'hut',
      attributes: { GRILLS: 'Yes', 'ACCESSIBLE SHOWERS': 'Accessible Showers' },
    },
    { campsite_id: 'ridge', attributes: { GRILLS: 'No' } },
  ]);
});

it('finds the parent once by public site or loop, behind an exact name', async () => {
  const { data } = await call(findFacilitiesTool, { query: 'Azure Tarn Cabin' });
  expect(data.facilities.map((row) => row.facility_id)).toEqual(['exact', 'cliffs']);
  expect(
    (await call(findCampgroundsTool, { query: 'Bald Eagle Chalk' })).data.campgrounds,
  ).toMatchObject([{ facility_id: 'cliffs' }]);
});

it('combines amenity, parent and site words across both finders', async () => {
  const query = 'Chalk dump station showers grills lantern kitchen';
  expect((await call(findFacilitiesTool, { query })).data.facilities).toMatchObject([
    { facility_id: 'cliffs' },
  ]);
  expect(
    (await call(findCampgroundsTool, { query, pets_allowed: true })).data.campgrounds,
  ).toMatchObject([{ facility_id: 'cliffs', matching_sites: 1 }]);
});

it.each([
  'Hidden Bluff',
  'marina',
  'standard',
  'scan',
  'unnamed',
  'A012',
  '001',
  'loop',
  'accessible',
  'potable',
  'water',
  'fuel provided',
  'placed',
  'base number',
  'distance',
  'rating',
  'pets',
  'boat ramp',
  'ice',
])('keeps %s out of parent search', async (word) => {
  expect((await call(findFacilitiesTool, { query: `Chalk ${word}` })).data.total).toBe(0);
});

it.each(codes)('matches the whole label %s in every spelling', async (query) => {
  const { data } = await call(findCampsitesTool, { ...scope, query });
  expect(data.campsites.map(({ name }) => name).sort()).toEqual([...codes].sort());
});

it.each([
  ['site #12', '012'],
  ['campsite 0012', '012'],
  ['A1', 'A1'],
  ['gs1', 'GS-01'],
  ['4d', '004D'],
  ['site 2', '02'],
  ['2', '02'],
  ['Loop 2', '203'],
  ['23A', '23-A'],
  ['Bald eagle 18', '018'],
  ['Tarn cabin', 'Azure Tarn Cabin'],
])('finds %s without matching partial labels or loop ranges', async (query, name) => {
  const { data } = await call(findCampsitesTool, { ...scope, query });
  expect(data).toMatchObject({
    campsites: [{ name }],
    per_facility: [{ matching: 1 }],
    applied_filters: { query },
  });
});

it('keeps label, whole loop and site filter failures distinct', async () => {
  expect((await call(findCampsitesTool, { ...scope, query: '23' })).data.total).toBe(0);
  const byId = await call(findCampsitesTool, {
    facility_ids: [],
    campsite_ids: ['hut'],
    query: '18',
  });
  expect(byId.data.notice).toContain('hut by query');
  const { data } = await call(findCampsitesTool, {
    ...scope,
    campsite_ids: ['twelve', 'hut', 'ridge'],
    query: '18',
    loop: 'Bald Eagle',
    pets_allowed: true,
  });
  expect(data.total).toBe(0);
  expect(data.notice).toContain('hut by query');
  expect(data.notice).toContain('ridge by pets_allowed (not stated)');
  expect(data.notice).toContain('loop');
  expect((await call(findCampsitesTool, { ...scope, query: 'empty' })).data.notice).toContain(
    'Without query',
  );
});

it('paginates the filtered sites and identifies a past-end offset', async () => {
  const input = { ...scope, query: 'Bald', loop: 'Bald eagle', limit: 1 };
  expect((await call(findCampsitesTool, input)).data).toMatchObject({
    campsites: [{ campsite_id: 'hut' }],
    total: 2,
    next_offset: 1,
  });
  expect((await call(findCampsitesTool, { ...input, offset: 1 })).data.campsites).toMatchObject([
    { campsite_id: 'ridge' },
  ]);
  expect((await call(findCampsitesTool, { ...input, offset: 2 })).data.notice).toContain(
    'past the end',
  );
});

it.each(['!!!', 'site #', 'campsite'])('leaves %s unset with a notice', async (query) => {
  const { data } = await call(findCampsitesTool, { ...scope, query, loop: 'Bald Eagle' });
  expect(data.total).toBe(2);
  expect(data.notice).toContain('left out');
  expect(data.applied_filters).not.toHaveProperty('query');
});

it('preserves the ID cap, scope requirement and query length bound', async () => {
  const failure = await fail(findCampsitesTool, { query: '18' });
  expect(failure.data.reason).toBe('scope_missing');
  expect(failure.text).toContain('facility_ids');
  expect((await fail(findCampsitesTool, { ...scope, query: 'x'.repeat(201) })).data.reason).toBe(
    'invalid_arguments',
  );
  const campsite_ids = Array.from({ length: 500 }, (_, i) => `unknown${i}`);
  const { data } = await call(findCampsitesTool, {
    ...scope,
    campsite_ids: [...campsite_ids, 'hut'],
    query: 'Tarn',
  });
  expect(data.total).toBe(0);
  expect(data.unread_campsite_ids).toEqual(['hut']);
});

it.each([
  ['Loop A 005', 'alpha'],
  ['A Loop 005', 'alpha'],
  ['Loop 1 site 2', 'second'],
  ['site 01 main', 'first'],
  ['Main #1', 'first'],
  ['Loop 2 site 1', 'first'],
  ['Loop 1 site 1', undefined],
  ['Loop 1 1', undefined],
  ['Main Loop 1 1', undefined],
  ['Group Loop 3', 'group'],
  ['Loop B Sites 1-22', 'range'],
])('distinguishes the loop and site in %s', async (query, id) => {
  const { data } = await call(findCampsitesTool, {
    facility_ids: ['sections'],
    campsite_ids: [],
    query,
  });
  expect(data.campsites.map((site) => site.campsite_id)).toEqual(id ? [id] : []);
});

it('retains the suffix on a marked site with a nonbreaking hyphen', async () => {
  const { data } = await call(findCampsitesTool, { ...scope, query: 'site 23‑A' });
  expect(data.campsites.map((row) => row.name)).toEqual(['23-A']);
});

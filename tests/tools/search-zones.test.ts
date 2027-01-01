/**
 * @fileoverview Permit zones in entry and parent searches, through the export loader.
 * @module tests/tools/search-zones.test
 */

import { expect, it } from 'vitest';
import { findCampgroundsTool } from '@/mcp-server/tools/definitions/find-campgrounds.tool.js';
import { findFacilitiesTool } from '@/mcp-server/tools/definitions/find-facilities.tool.js';
import { findPermitEntriesTool } from '@/mcp-server/tools/definitions/find-permit-entries.tool.js';
import { appendRows, call, useDirectory } from './harness.js';

const entry = (
  PermitEntranceID: string,
  FacilityID: string,
  PermitEntranceName: string,
  PermitEntranceDescription = '',
) => ({
  PermitEntranceID,
  FacilityID,
  PermitEntranceName,
  PermitEntranceDescription,
  PermitEntranceType: 'Trailhead',
});

useDirectory({
  Facilities: appendRows(
    [
      {
        FacilityID: 'ridge',
        FacilityName: 'Pika Ridge',
        FacilityTypeDescription: 'Permit',
        FacilityLatitude: '39.5',
        FacilityLongitude: '-111.5',
      },
      {
        FacilityID: 'other',
        FacilityName: 'Pika Flats',
        FacilityTypeDescription: 'Permit',
        FacilityDescription: 'Ochre Crags',
      },
      { FacilityID: 'lake', FacilityName: 'Pika Lake', FacilityTypeDescription: 'Campground' },
      { FacilityID: 'named', FacilityName: 'Ochre Crags', FacilityTypeDescription: 'Permit' },
    ].map((row) => ({ ...row, Reservable: 'true', Enabled: 'true' })),
  ),
  PermitEntrances: appendRows([
    entry('zone', 'ridge', 'AA16'),
    entry('mentions', 'ridge', 'JM00', 'Past Ochre Crags'),
    entry('name', 'other', 'Ochre Crags'),
    entry('north', 'lake', 'K3'),
    entry('south', 'lake', 'K8'),
    entry('a', 'ridge', 'SEKI..'),
    entry('b', 'ridge', 'SEKI'),
    entry('c', 'ridge', 'SEKI..'),
  ]),
  PermitEntranceZones: appendRows([
    { PermitEntranceID: 'zone', Zone: 'Ochre Crags' },
    { PermitEntranceID: 'mentions', Zone: ' Unknown ' },
    { PermitEntranceID: 'name', Zone: ' ' },
    { PermitEntranceID: 'north', Zone: 'Pika Narrows' },
    { PermitEntranceID: 'south', Zone: 'Pika Narrows' },
    { PermitEntranceID: 'a', Zone: 'Mount Whitney' },
  ]),
});

it('keeps the code and zone distinct and leaves placeholder zones out of search', async () => {
  const { data } = await call(findPermitEntriesTool, {
    query: 'AA16',
    facility_ids: [],
    entry_ids: [],
  });
  expect(data.entries).toMatchObject([{ entry_id: 'zone', name: 'AA16', zone: 'Ochre Crags' }]);
  expect(
    (
      await call(findPermitEntriesTool, {
        query: 'unknown',
        facility_ids: ['ridge'],
        entry_ids: [],
      })
    ).data.total,
  ).toBe(0);
});

it('places an exact entry name before the zone and the zone before descriptive text', async () => {
  const located = await call(findPermitEntriesTool, {
    query: 'Ochre Crags UT',
    facility_ids: [],
    entry_ids: [],
  });
  expect(located.data.entries.map((row) => row.entry_id)).toEqual(['zone', 'mentions']);
  const query = 'Ochre Crags';
  const { data } = await call(findPermitEntriesTool, { query, facility_ids: [], entry_ids: [] });
  expect(data.entries.map((row) => row.entry_id)).toEqual(['name', 'zone', 'mentions']);
  const first = await call(findPermitEntriesTool, {
    query,
    facility_ids: ['ridge'],
    entry_ids: ['mentions', 'zone', 'name'],
    sections: ['basics'],
    limit: 1,
  });
  expect(first.data).toMatchObject({
    total: 2,
    entries: [{ entry_id: 'zone', name: 'AA16', zone: query }],
  });
  expect(
    (await call(findPermitEntriesTool, { query, facility_ids: [], entry_ids: [], offset: 3 })).data
      .notice,
  ).toContain('past the end');
});

it('keeps the ordering of equivalent entry codes when only one has a zone', async () => {
  const { data } = await call(findPermitEntriesTool, {
    query: 'SEKI..',
    facility_ids: ['ridge'],
    entry_ids: [],
    include_unlisted: true,
  });
  expect(data.entries.map((row) => row.entry_id)).toEqual(['a', 'b', 'c']);
});

it('puts a parent found by zone after an exact name and ahead of a child name', async () => {
  const { data } = await call(findFacilitiesTool, { query: 'Ochre Crags', kinds: ['permit'] });
  expect(data.facilities.map((row) => row.facility_id)).toEqual(['named', 'ridge', 'other']);
});

it('keeps every entry but returns a campground parent just once', async () => {
  const query = 'Pika Narrows';
  expect(
    (await call(findPermitEntriesTool, { query, facility_ids: [], entry_ids: [] })).data.total,
  ).toBe(2);
  expect((await call(findCampgroundsTool, { query })).data.campgrounds).toMatchObject([
    { facility_id: 'lake' },
  ]);
  expect((await call(findFacilitiesTool, { query, kinds: ['permit'] })).data.total).toBe(0);
});

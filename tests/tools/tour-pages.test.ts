/**
 * @fileoverview Ticket and timed-entry pages whose tours are missing from the export.
 * @module tests/tools/tour-pages.test
 */
import type { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { findAreasTool } from '@/mcp-server/tools/definitions/find-areas.tool.js';
import { findFacilitiesTool } from '@/mcp-server/tools/definitions/find-facilities.tool.js';
import { findToursTool } from '@/mcp-server/tools/definitions/find-tours.tool.js';
import { getFacilitiesTool } from '@/mcp-server/tools/definitions/get-facilities.tool.js';
import { appendRows, call, publishPages, useDirectory } from './harness.js';

type Input = z.input<typeof findToursTool.input>;
const find = (input: Partial<Input>) => call(findToursTool, input as Input);
const pages = {
  '/tour/sitemap1.xml.gz': [
    '/ticket/234640/ticket/106',
    '/ticket/234640/ticket/219',
    '/ticket/234640/ticket/late',
    '/ticket/234640/ticket/late',
    '/ticket/springs/ticket/walk',
  ],
  '/timedentry_tour/sitemap1.xml.gz': ['/timed-entry/10086910/ticket/gate'],
};

describe('tours known from their pages alone', () => {
  const directory = useDirectory({
    Facilities: appendRows([
      {
        FacilityID: 'springs',
        FacilityName: 'Ruby Springs',
        FacilityTypeDescription: 'Ticket Facility',
        ParentRecAreaID: '1092',
        FacilityLatitude: '35.2',
        FacilityLongitude: '-111.45',
        Reservable: 'true',
      },
    ]),
  });

  it('keeps the recorded count and paging independent of missing records', async () => {
    publishPages(directory.mirrorDir, pages);
    const first = await find({ facility_ids: ['234640'], limit: 1 });
    expect(first.data).toMatchObject({ total: 2, next_offset: 1, hidden_unlisted: 18 });
    expect(first.data.tours).toHaveLength(1);
    expect(first.data.tours[0]?.tour_id).toBe('106');
    expect((await find({ facility_ids: ['234640'], offset: 1 })).data.tours[0]?.tour_id).toBe(
      '219',
    );
  });

  it('repeats each missing page once outside recorded pagination, including past the end', async () => {
    publishPages(directory.mirrorDir, pages);
    for (const offset of [0, 1, 2]) {
      const { data, text } = await find({
        facility_ids: ['234640'],
        limit: 1,
        offset,
        sections: ['basics'],
      });
      expect(data.total).toBe(2);
      expect(data.tours_without_details).toEqual([
        {
          facility_id: '234640',
          facility_name: 'MAMMOTH CAVE NATIONAL PARK TOURS',
          tour_id: 'late',
          booking_url: 'https://www.recreation.gov/ticket/234640/ticket/late',
        },
      ]);
      expect(data.notice).toContain('234640');
      expect(text).toContain('https://www.recreation.gov/ticket/234640/ticket/late');
    }
  });

  it('keeps selected pages separate from trait matches and explains unknown or excluded IDs', async () => {
    publishPages(directory.mirrorDir, pages);
    const { data } = await find({
      tour_ids: ['gate', 'walk', 'fake'],
      facility_ids: ['10086910'],
      max_steps: 0,
      accessible: true,
    });
    expect(data.tours_without_details).toEqual([
      expect.objectContaining({
        tour_id: 'gate',
        booking_url: 'https://www.recreation.gov/timed-entry/10086910/ticket/gate',
      }),
    ]);
    expect(data.tours).toEqual([]);
    expect(data.notice).toContain('Filtered out tour IDs: walk.');
    expect(data.notice).toContain('no tour with the ID fake.');
    expect(data.notice).not.toContain('No tour matched');
    expect(data.notice).toContain('steps');
    expect(data.notice).toContain('filters');
  });

  it('uses the parent for place, including the area name, and requires every location filter', async () => {
    publishPages(directory.mirrorDir, pages);
    const near = { latitude: 35.2, longitude: -111.45, radius_miles: 5 };
    for (const query of ['Ruby Springs', 'Coconino', 'Springs AZ']) {
      const { data } = await find({ query, near, area_id: '1092', state: 'AZ' });
      expect(data.tours_without_details?.map((row) => row.tour_id)).toEqual(['walk']);
      expect(data.notice).not.toMatch(/No tour matched|publishes no tours/);
    }
    for (const other of [
      { state: 'UT' },
      { area_id: '2991' },
      { near: { ...near, latitude: 40 } },
      { query: 'ghost' },
    ]) {
      const { data } = await find({ facility_ids: ['springs'], tour_ids: ['walk'], ...other });
      expect(data.tours_without_details).toBeUndefined();
      expect(data.notice).toContain('Filtered out tour IDs: walk.');
      expect(data.notice).not.toMatch(/publishes no tours|no tour with the ID/);
    }
  });

  it('distinguishes a page with no point from one outside the radius', async () => {
    publishPages(directory.mirrorDir, {
      '/tour/sitemap1.xml.gz': ['/ticket/10086910/ticket/timed', '/ticket/234640/ticket/cave'],
    });
    const { data } = await find({
      tour_ids: ['timed', 'cave'],
      near: { latitude: 35.2, longitude: -111.45 },
    });
    expect(data.tours_without_details).toBeUndefined();
    expect(data.notice).toContain('Tour IDs without a location for near: timed.');
    expect(data.notice).toContain('Filtered out tour IDs: cave.');
    expect(data.notice).not.toMatch(/No wider radius|No tour matched/);
  });

  it('keeps the untyped page even when no recorded tour has the requested type', async () => {
    publishPages(directory.mirrorDir, pages);
    const { data } = await find({ facility_ids: ['springs'], tour_type: 'unspecified' });
    expect(data.tours_without_details?.map((row) => row.tour_id)).toEqual(['walk']);
    expect(data.notice).toContain('No recorded tour has the type');
  });

  it('reports a count with no place or ID scope, even when a trait is supplied', async () => {
    publishPages(directory.mirrorDir, pages);
    for (const input of [{}, { accessible: true }, { query: '---' }]) {
      const { data } = await find(input);
      expect(data.tours_without_details).toBeUndefined();
      expect(data.notice).toContain('3 tour pages');
    }
  });

  it('names a missing tour through other ID lookups', async () => {
    publishPages(directory.mirrorDir, pages);
    const facility = await call(getFacilitiesTool, { facility_ids: ['walk', 'springs'] });
    expect(facility.data.facilities[0]?.tour_count).toBe(0);
    const area = await call(findAreasTool, { area_ids: ['walk'] });
    const scoped = await call(findFacilitiesTool, { area_id: 'walk' });
    for (const { data } of [facility, area, scoped]) {
      expect(data.notice).toContain('walk is a tour_id (facility springs)');
    }
  });

  it('uses partial lists without inventing the name of an absent parent', async () => {
    publishPages(
      directory.mirrorDir,
      { '/tour/sitemap1.xml.gz': ['/ticket/absent/ticket/seen'] },
      { unread: ['/ticket/sitemap1.xml.gz'] },
    );
    const { data } = await find({ tour_ids: ['seen'] });
    expect(data.tours_without_details).toEqual([
      {
        facility_id: 'absent',
        tour_id: 'seen',
        booking_url: 'https://www.recreation.gov/ticket/absent/ticket/seen',
      },
    ]);
    expect(data.notice).toContain('incomplete');
    expect(data.notice).not.toMatch(/no tour with|No tour matched/);
    expect((await find({ tour_ids: ['walk'] })).data.tours_without_details).toBeUndefined();
  });
});

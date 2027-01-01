/**
 * @fileoverview Vehicle permit supplementation across the directory and history tools.
 * @module tests/tools/vehicle-permits.test
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { findFacilitiesTool } from '@/mcp-server/tools/definitions/find-facilities.tool.js';
import { findPermitEntriesTool } from '@/mcp-server/tools/definitions/find-permit-entries.tool.js';
import { getBookingHistoryTool } from '@/mcp-server/tools/definitions/get-booking-history.tool.js';
import { getFacilitiesTool } from '@/mcp-server/tools/definitions/get-facilities.tool.js';
import { closeStore } from '@/services/directory/directory-store.js';
import { buildFixtureDirectory } from '../fixtures/export-fixture.js';
import { tempDir } from '../fixtures/temp-dir.js';
import { appendRows, call, freezeClock, openStoreOn, publishPages } from './harness.js';

describe('vehicle permits in history but missing from the export', () => {
  let root: string;
  const facility_ids = ['drive'];
  const url = 'https://www.recreation.gov/vehiclepermits/drive';
  beforeAll(async () => {
    freezeClock();
    root = tempDir();
    await buildFixtureDirectory(
      root,
      {
        PermitEntrances: appendRows([
          { FacilityID: 'drive', PermitEntranceID: 'unit', PermitEntranceName: 'Test Unit' },
        ]),
        Tours: appendRows([{ FacilityID: 'drive', TourID: 'bus', TourName: 'Bus' }]),
        RecAreas: appendRows([
          { RecAreaID: 'dup', RecAreaName: 'Other' },
          { RecAreaID: 'dup2', RecAreaName: 'Other' },
        ]),
      },
      [
        {
          id: 'drive',
          name: 'Trail Access',
          agency: 'USFS',
          area: 'Inyo National Forest',
          point: { lat: 37.5, lon: -119 },
        },
        { id: 'park', name: 'Parking', area: 'Other' },
        { id: '232447', name: 'Stale Name' },
      ],
    );
    openStoreOn(root);
  });
  afterAll(() => {
    closeStore();
    vi.useRealTimers();
  });

  it('indexes the permit, keeps its children and prefers the export on collision', async () => {
    const { data, text } = await call(findFacilitiesTool, {
      query: 'vehicle permit',
      state: 'CA',
      agency: 'FS',
      area_id: '1064',
      kinds: ['permit'],
      order: 'most_booked',
    });
    expect(data.facilities).toMatchObject([
      {
        facility_id: 'drive',
        raw_type: 'Vehicle Permit',
        name: 'Trail Access',
        booking_url: url,
        entry_count: 1,
        tour_count: 1,
      },
    ]);
    expect(text).toContain('Reservation archive type');
    const entries = await call(findPermitEntriesTool, { facility_ids, entry_ids: [] });
    expect(entries.data.entries).toMatchObject([{ entry_id: 'unit', booking_url: url }]);
    expect(entries.data.per_facility).toMatchObject([{ booking_url: url }]);
    const detail = await call(getFacilitiesTool, { facility_ids: ['drive', 'park', '232447'] });
    expect(detail.data.facilities[1]).not.toHaveProperty('area');
    expect(detail.data.facilities[2]).toMatchObject({
      kind: 'campground',
      name: 'Upper Pines Campground',
    });
    expect(detail.data.notice).toContain('reservation archive');
    expect(
      (await call(getBookingHistoryTool, { facility_ids })).data.facilities[0]?.booking_url,
    ).toBe(url);
  });

  it('prefers the listed path and hides only known absences', async () => {
    publishPages(root, { '/vehiclepermit/sitemap1.xml.gz': ['/vehiclepermits/drive'] });
    const params = { query: 'vehicle permit' };
    const page = await call(findFacilitiesTool, params);
    expect(page.data.facilities).toMatchObject([
      { facility_id: 'drive', listed: true, booking_url: url },
    ]);
    expect(page.data.hidden_unlisted).toBe(1);
    const all = await call(findFacilitiesTool, { ...params, include_unlisted: true });
    expect(all.data.total).toBe(2);
    expect(all.data.facilities.find((f) => f.facility_id === 'park')).not.toHaveProperty(
      'booking_url',
    );
  });
});

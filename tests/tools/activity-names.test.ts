/**
 * @fileoverview One label can select several activity IDs, even on a single record.
 * @module tests/tools/activity-names.test
 */

import { describe, expect, it } from 'vitest';
import { findAreasTool } from '@/mcp-server/tools/definitions/find-areas.tool.js';
import { findCampgroundsTool } from '@/mcp-server/tools/definitions/find-campgrounds.tool.js';
import { findFacilitiesTool } from '@/mcp-server/tools/definitions/find-facilities.tool.js';
import { appendRows, call, fail, useDirectory } from './harness.js';

describe('activity names shared across IDs', () => {
  useDirectory({
    EntityActivities: appendRows([
      { ActivityID: '100038', EntityID: '232147', EntityType: 'Campground' },
      { ActivityID: '100104', EntityID: '232147', EntityType: 'Campground' },
      { ActivityID: '100104', EntityID: '10207636', EntityType: 'Campground' },
      { ActivityID: '100015', EntityID: '1092', EntityType: 'Rec Area' },
      { ActivityID: '100083', EntityID: '1092', EntityType: 'Rec Area' },
      { ActivityID: '100083', EntityID: '1064', EntityType: 'Rec Area' },
    ]),
  });

  it('keeps explicit IDs exact and rejects a partial name', async () => {
    const { data } = await call(findFacilitiesTool, { activity: '100038' });
    expect(data.facilities.map((row) => row.facility_id)).toEqual(['232147']);
    expect(data.applied_filters).not.toHaveProperty('activity_ids');
    expect((await fail(findFacilitiesTool, { activity: 'scuba' })).data.reason).toBe(
      'unknown_activity',
    );
  });

  it('unions before paging, with all resolved IDs on both surfaces', async () => {
    const first = await call(findFacilitiesTool, { activity: 'Scuba Diving', limit: 1 });
    const last = await call(findFacilitiesTool, { activity: 'scuba-diving', limit: 1, offset: 1 });
    expect(first.data).toMatchObject({
      total: 2,
      next_offset: 1,
      applied_filters: { activity: 'SCUBA DIVING', activity_ids: ['100038', '100104'] },
    });
    expect(first.text).toContain('activity_ids = 100038, 100104');
    expect(last.data).not.toHaveProperty('next_offset');
    expect(
      [...first.data.facilities, ...last.data.facilities].map((row) => row.facility_id).sort(),
    ).toEqual(['10207636', '232147']);
    const past = await call(findFacilitiesTool, { activity: 'scubadiving', offset: 2 });
    expect(past.data).toMatchObject({ total: 2, facilities: [] });
  });

  it('applies site filters and counts each campground once', async () => {
    const { data, text } = await call(findCampgroundsTool, {
      activity: 'ScubaDiving',
      usage: 'any',
    });
    expect(data.campgrounds.map((row) => row.facility_id).sort()).toEqual(['10207636', '232147']);
    expect(text).toContain('activity_ids = 100038, 100104');
  });

  it.each(['Star Gazing', 'star-gazing', 'STARGAZING'])(
    'returns each area once for %s',
    async (activity) => {
      const { data, text } = await call(findAreasTool, { activity, area_ids: [] });
      expect(data.areas.map((row) => row.area_id).sort()).toEqual(['1064', '1092']);
      expect(data.applied_filters?.activity_ids).toEqual(['100015', '100083']);
      expect(text).toContain('activity_ids = 100015, 100083');
      expect((await call(findAreasTool, { activity, area_ids: [], state: 'AZ' })).data.total).toBe(
        1,
      );
    },
  );
});

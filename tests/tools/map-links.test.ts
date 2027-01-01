/**
 * @fileoverview Dedicated map fields and the Links table, through both record readers.
 * @module tests/tools/map-links.test
 */
import { describe, expect, it } from 'vitest';
import { findAreasTool } from '@/mcp-server/tools/definitions/find-areas.tool.js';
import { getFacilitiesTool } from '@/mcp-server/tools/definitions/get-facilities.tool.js';
import { appendRows, call, useDirectory } from './harness.js';

describe('agency map links', () => {
  const map = 'https://example.org/Trail.pdf';
  const guide = 'https://example.org/guide';
  const maps = [
    ['trail', map],
    ['same', 'http://WWW.example.org/guide/'],
    ['case', 'https://example.org/Guide'],
    ['broken', 'https://'],
    ['file', 'file:///trail'],
  ] as const;
  useDirectory({
    Facilities: appendRows(
      maps.map(([id, url]) => ({
        FacilityID: id,
        FacilityName: id,
        FacilityMapURL: url,
      })),
    ),
    RecAreas: appendRows([{ RecAreaID: 'park', RecAreaName: 'Park', RecAreaMapURL: map }]),
    Links: appendRows(
      maps.map(([id]) => ({
        EntityType: 'Asset',
        EntityID: id,
        URL: guide,
        Title: 'Guide',
      })),
    ),
  });

  it('preserves existing order and ignores invalid maps and equivalent addresses', async () => {
    const { data } = await call(getFacilitiesTool, {
      facility_ids: ['same', 'broken', 'file'],
      sections: ['links'],
    });
    expect(data.facilities.map((row) => row.links)).toEqual([
      [{ title: 'Guide', url: guide }],
      [{ title: 'Guide', url: guide }],
      [{ title: 'Guide', url: guide }],
    ]);
  });

  it('appends a map without inventing a title or folding case-sensitive paths', async () => {
    const { data, text } = await call(getFacilitiesTool, {
      facility_ids: ['trail', 'case'],
      sections: ['links'],
    });
    expect(data.facilities[0]?.links).toEqual([
      { title: 'Guide', url: guide },
      { type: 'Map', url: map },
    ]);
    expect(data.facilities[1]?.links?.[1]).toEqual({
      type: 'Map',
      url: 'https://example.org/Guide',
    });
    expect(text).toContain(`[${map}](<${map}>) · Map`);
  });

  it('uses the area map even without a Links row, only when requested', async () => {
    const { data, text } = await call(findAreasTool, { area_ids: ['park'], include: ['links'] });
    expect(data.areas[0]?.links).toEqual([{ type: 'Map', url: map }]);
    expect(text).toContain(`[${map}](<${map}>) · Map`);
    const omitted = await call(findAreasTool, { area_ids: ['park'] });
    expect(omitted.data.areas[0]).not.toHaveProperty('links');
    expect(omitted.text).not.toContain(map);
  });
});

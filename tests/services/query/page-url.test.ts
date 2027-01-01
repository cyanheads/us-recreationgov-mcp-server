/**
 * @fileoverview Tests for where a record's page is: the design's path table while
 * the page lists are incomplete, the sitemap's own path once a record is in one,
 * and nothing for a record known to have no page.
 * @module tests/services/query/page-url.test
 */

import { describe, expect, it } from 'vitest';
import type { Directory } from '@/services/directory/directory-store.js';
import type { FacilityKind, ListedKind, ListedState } from '@/services/directory/types.js';
import { areaPage, campsiteUrl, facilityPage, tourPage } from '@/services/query/page-url.js';

const HOST = 'https://www.recreation.gov';

/** A directory that gives every record the same state, and notes what it was asked. */
function directoryOf(state: ListedState): { asked: [ListedKind, string][]; directory: Directory } {
  const asked: [ListedKind, string][] = [];
  const listed = (kind: ListedKind, id: string) => {
    asked.push([kind, id]);
    return state;
  };
  return { asked, directory: { listed } as unknown as Directory };
}
const unknown = directoryOf({ state: 'unknown' }).directory;

describe('while the page lists are incomplete', () => {
  it.each<[kind: FacilityKind, path: string]>([
    ['campground', '/camping/campgrounds/7'],
    ['permit', '/permits/7'],
    ['tree_permit', '/tree-permits/7'],
    ['day_pass', '/activitypass/7'],
    ['venue', '/venues/7'],
    ['ticket', '/ticket/facility/7'],
    ['timed_entry', '/timed-entry/7'],
  ])('builds the page of a reservable %s, and of one that takes no reservations', (kind, path) => {
    expect(facilityPage(unknown, { id: '7', kind, raw_type: kind, reservable: 1 })).toEqual({
      url: `${HOST}${path}`,
    });
    expect(facilityPage(unknown, { id: '7', kind, raw_type: kind, reservable: 0 })).toEqual({
      url: `${HOST}/camping/poi/7`,
    });
  });

  it('builds the page of an area, a tour, and a campsite', () => {
    expect(areaPage(unknown, '1092')).toEqual({ url: `${HOST}/gateways/1092` });
    expect(tourPage(unknown, '5', { id: '7', kind: 'ticket' })).toEqual({
      url: `${HOST}/ticket/7/ticket/5`,
    });
    expect(tourPage(unknown, '5', { id: '7', kind: 'timed_entry' })).toEqual({
      url: `${HOST}/timed-entry/7/ticket/5`,
    });
    expect(campsiteUrl('9', {})).toBe(`${HOST}/camping/campsites/9`);
  });

  it('escapes an ID that a URL can’t hold as it is', () => {
    expect(areaPage(unknown, 'a b"<').url).toBe(`${HOST}/gateways/a%20b%22%3C`);
  });
});

describe('once a record’s page is known', () => {
  it('uses the sitemap’s path, whatever its kind says', () => {
    const { asked, directory } = directoryOf({ state: 'listed', path: '/camping/poi/7' });
    const page = { listed: true, url: `${HOST}/camping/poi/7` };
    expect(
      facilityPage(directory, { id: '7', kind: 'permit', raw_type: 'Permit', reservable: 1 }),
    ).toEqual(page);
    expect(areaPage(directory, '7')).toEqual(page);
    expect(tourPage(directory, '7', { id: '8', kind: 'ticket' })).toEqual(page);
    // Tours, areas, and facilities share ID numbers, so each is looked up as what it is.
    expect(asked).toEqual([
      ['facility', '7'],
      ['area', '7'],
      ['tour', '7'],
    ]);
  });

  it('gives an unlisted record no page, and its campsites none either', () => {
    const { directory } = directoryOf({ state: 'unlisted' });
    const page = facilityPage(directory, {
      id: '7',
      kind: 'campground',
      raw_type: 'Campground',
      reservable: 1,
    });
    expect(page).toEqual({ listed: false });
    expect(areaPage(directory, '7')).toEqual({ listed: false });
    expect(campsiteUrl('9', page)).toBeUndefined();
    expect(campsiteUrl('9', { listed: true, url: HOST })).toBe(`${HOST}/camping/campsites/9`);
  });
});

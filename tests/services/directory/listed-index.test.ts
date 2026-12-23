/**
 * @fileoverview Tests for telling from the stored page lists whether a record
 * has a page: what a path says it is about, and when a missing one means
 * unlisted rather than unknown.
 * @module tests/services/directory/listed-index.test
 */

import { describe, expect, it } from 'vitest';
import type { ListedPages } from '@/services/directory/current-files.js';
import { ListedIndex } from '@/services/directory/listed-index.js';
import { SCHEMA_VERSION } from '@/services/directory/schema.js';
import type { ListedKind } from '@/services/directory/types.js';

const READ_AT = '2026-12-22T06:00:10.000Z';

/** Page lists as stored, with every file of `sets` read and those of `missing` not yet. */
function pagesOf(sets: Record<string, string[]>, missing: string[] = []): ListedPages {
  return {
    schemaVersion: SCHEMA_VERSION,
    expected: [...Object.keys(sets), ...missing],
    files: Object.fromEntries(
      Object.entries(sets).map(([file, paths]) => [
        file,
        { checkedAt: READ_AT, readAt: READ_AT, paths },
      ]),
    ),
  };
}

const UNKNOWN = { state: 'unknown' };
const UNLISTED = { state: 'unlisted' };

describe('ListedIndex', () => {
  it('knows nothing before the first pass', () => {
    const index = new ListedIndex(undefined);
    expect(index.lookup('facility', '233273')).toEqual(UNKNOWN);
    expect(index.filesExpected).toBeUndefined();
    expect(index.filesRead).toBe(0);
    expect(index.sitemapDate).toBeUndefined();
  });

  it('calls a record unlisted only once every file the index names was read', () => {
    const sets = { '/permit/sitemap1.xml.gz': ['/permits/233273'] };
    const partial = new ListedIndex(pagesOf(sets, ['/tour/sitemap1.xml.gz']));
    expect(partial.lookup('facility', '233273')).toEqual({
      state: 'listed',
      path: '/permits/233273',
    });
    expect(partial.lookup('facility', '233260')).toEqual(UNKNOWN);
    expect(partial.lookup('tour', '1')).toEqual(UNKNOWN);
    expect([partial.filesRead, partial.filesExpected]).toEqual([1, 2]);

    const complete = new ListedIndex(pagesOf({ ...sets, '/tour/sitemap1.xml.gz': [] }));
    expect(complete.lookup('facility', '233273').state).toBe('listed');
    expect(complete.lookup('facility', '233260')).toEqual(UNLISTED);
    expect(complete.lookup('tour', '1')).toEqual(UNLISTED);
  });

  it('knows nothing from an index whose files are all still to be read', () => {
    const index = new ListedIndex(pagesOf({}, ['/permit/sitemap1.xml.gz']));
    expect(index.lookup('facility', '233273')).toEqual(UNKNOWN);
    expect(index.sitemapDate).toBeUndefined();
  });

  // One path of each shape the site's page lists hold, under the file type it comes from.
  it.each<[type: string, path: string, kind: ListedKind, id: string]>([
    ['recarea', '/gateways/2554', 'area', '2554'],
    ['tour', '/ticket/234640/ticket/314', 'tour', '314'],
    ['timedentry_tour', '/timed-entry/10086990/ticket/10086991', 'tour', '10086991'],
    ['ticketfacility', '/ticket/facility/234640', 'facility', '234640'],
    ['timedentry', '/timed-entry/10086990', 'facility', '10086990'],
    ['campground', '/camping/campgrounds/232447', 'facility', '232447'],
    ['facility', '/camping/poi/258537', 'facility', '258537'],
    ['permit', '/permits/233273', 'facility', '233273'],
    ['vehiclepermit', '/vehiclepermits/3332403', 'facility', '3332403'],
    ['activitypass', '/activitypass/AP21433', 'facility', 'AP21433'],
    ['venuereservations', '/venues/VR2299', 'facility', 'VR2299'],
    [
      'treepermit',
      '/tree-permits/864f1d5e-ebb7-11ea-98dd-e638fec87f2e',
      'facility',
      '864f1d5e-ebb7-11ea-98dd-e638fec87f2e',
    ],
  ])(
    'reads a page of %s as that of one record, whatever the file is called',
    (type, path, kind, id) => {
      for (const name of [type, 'renamed']) {
        const index = new ListedIndex(pagesOf({ [`/${name}/sitemap1.xml.gz`]: [path] }));
        for (const other of ['area', 'facility', 'tour'] as const) {
          expect(index.lookup(other, id)).toEqual(
            other === kind ? { state: 'listed', path } : UNLISTED,
          );
        }
      }
    },
  );

  it('keeps apart a tour, a facility, and an area that share an ID', () => {
    const paths = ['/ticket/10/ticket/300', '/camping/poi/300', '/gateways/300'];
    const index = new ListedIndex(pagesOf({ '/tour/sitemap1.xml.gz': paths }));
    expect(
      (['tour', 'facility', 'area'] as const).map((kind) => index.lookup(kind, '300')),
    ).toEqual(paths.map((path) => ({ state: 'listed', path })));
  });

  it('finds no record behind a name every object has', () => {
    const index = new ListedIndex(pagesOf({ '/permit/sitemap1.xml.gz': ['/permits/1'] }));
    expect(index.lookup('facility', 'constructor')).toEqual(UNLISTED);
    expect(index.lookup('facility', '__proto__')).toEqual(UNLISTED);
  });

  it('is as old as the oldest set in use, not as the last check', () => {
    const pages = pagesOf({ '/permit/sitemap1.xml.gz': [], '/recarea/sitemap1.xml.gz': [] });
    pages.files['/tour/sitemap1.xml.gz'] = {
      checkedAt: READ_AT,
      readAt: '2026-12-09T23:59:59.000Z',
      heldCount: 3,
      paths: ['/ticket/1/ticket/2'],
    };
    pages.expected.push('/tour/sitemap1.xml.gz');
    const index = new ListedIndex(pages);
    expect(index.sitemapDate).toBe('2026-12-09');
    // A set held on to counts as read.
    expect([index.filesRead, index.filesExpected]).toEqual([3, 3]);
    expect(index.lookup('tour', '2').state).toBe('listed');
    expect(index.lookup('tour', '3')).toEqual(UNLISTED);
  });
});

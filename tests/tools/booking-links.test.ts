/**
 * @fileoverview Tests that a record's page is right before any page list has
 * been read: the path built from its kind is the one Recreation.gov's sitemaps
 * gave it on 2026-12-22, for every kind of facility, tours, and areas. Once they
 * are read, the link stays and a record without a page loses its own.
 * @module tests/tools/booking-links.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { findAreasTool } from '@/mcp-server/tools/definitions/find-areas.tool.js';
import { findCampgroundsTool } from '@/mcp-server/tools/definitions/find-campgrounds.tool.js';
import { findCampsitesTool } from '@/mcp-server/tools/definitions/find-campsites.tool.js';
import { findFacilitiesTool } from '@/mcp-server/tools/definitions/find-facilities.tool.js';
import { findPermitEntriesTool } from '@/mcp-server/tools/definitions/find-permit-entries.tool.js';
import { findToursTool } from '@/mcp-server/tools/definitions/find-tours.tool.js';
import { getFacilitiesTool } from '@/mcp-server/tools/definitions/get-facilities.tool.js';
import { FACILITY_KINDS } from '@/services/directory/types.js';
import { call, publishPages, useDirectory } from './harness.js';
import { REAL_PAGES, withMoreRecords } from './more-records.js';

const HOST = 'https://www.recreation.gov';
/** Reservable, and in no sitemap. */
const UNLISTED_FACILITIES = ['10086745', '233260', 'AP22173'];
/** In no sitemap either, though nobody can book it. */
const BIG_CREEK = '238992';
const UNLISTED_TOURS = ['1008', '101', '108', '109', '122', '124', '142', '2', '45', '97'];

/** The real pages by what they are of. A tour's path ends in `/ticket/{id}` under its facility. */
const real = { areas: new Map(), facilities: new Map(), tours: new Map() } as Record<
  'areas' | 'facilities' | 'tours',
  Map<string, string>
>;
for (const path of Object.values(REAL_PAGES).flat()) {
  const id = path.slice(path.lastIndexOf('/') + 1);
  if (path.startsWith('/gateways/')) real.areas.set(id, HOST + path);
  else if (/\/ticket\/[^/]+$/.test(path)) real.tours.set(id, HOST + path);
  else real.facilities.set(id, HOST + path);
}

/** Every link the finders give, by record. */
async function readLinks() {
  const everything = { include_unlisted: true, limit: 500 };
  const { facilities } = (await call(findFacilitiesTool, everything)).data;
  // The ID lists have defaults, which their preprocess step hides from the types.
  const { tours } = (await call(findToursTool, everything as z.input<typeof findToursTool.input>))
    .data;
  const { areas } = (
    await call(findAreasTool, { limit: 500 } as z.input<typeof findAreasTool.input>)
  ).data;
  return {
    kinds: new Map(facilities.map(({ facility_id, kind }) => [facility_id, kind])),
    facilities: new Map(facilities.map((row) => [row.facility_id, row.booking_url])),
    tours: new Map(tours.map((row) => [row.tour_id, row.booking_url])),
    areas: new Map(areas.map((row) => [row.area_id, row.page_url])),
  };
}

describe('the page of a record', () => {
  const directory = useDirectory(withMoreRecords());

  it('is the real one before any page list is read, for every kind', async () => {
    const links = await readLinks();
    expect([real.facilities.size, real.tours.size, real.areas.size]).toEqual([28, 19, 19]);
    for (const what of ['facilities', 'tours', 'areas'] as const) {
      for (const [id, url] of real[what]) expect([id, links[what].get(id)]).toEqual([id, url]);
    }
    const covered = new Set([...real.facilities.keys()].map((id) => links.kinds.get(id)));
    expect([...covered].sort()).toEqual([...FACILITY_KINDS].sort());
    // Not knowing yet, it links the ones without a page too.
    for (const id of UNLISTED_FACILITIES) expect(links.facilities.get(id)).toContain(id);
  });

  it('is the same from every tool that returns one', async () => {
    const { campgrounds } = (await call(findCampgroundsTool, { limit: 500 })).data;
    const known = campgrounds.filter(({ facility_id }) => real.facilities.has(facility_id));
    expect(known.length).toBeGreaterThan(10);
    for (const { booking_url, facility_id } of known) {
      expect(booking_url).toBe(real.facilities.get(facility_id));
    }
    const facility_ids = [...real.facilities.keys()];
    const read = (await call(getFacilitiesTool, { facility_ids, sections: ['contact'] })).data;
    expect(read.facilities.map((row) => row.booking_url)).toEqual([...real.facilities.values()]);
    const input = { facility_ids: ['233396'] } as z.input<typeof findPermitEntriesTool.input>;
    const permit = (await call(findPermitEntriesTool, input)).data;
    expect(permit.entries).toHaveLength(3);
    for (const row of [...permit.entries, ...permit.per_facility]) {
      expect(row.booking_url).toBe(real.facilities.get('233396'));
    }
  });

  // Last, since it changes the page lists the suite serves.
  it('stays once the lists are read, and an unlisted record has none', async () => {
    const before = await readLinks();
    publishPages(directory.mirrorDir, REAL_PAGES);
    const after = await readLinks();
    for (const what of ['facilities', 'tours', 'areas'] as const) {
      const without = [...after[what]].filter(([, url]) => url === undefined).map(([id]) => id);
      expect(without.sort()).toEqual(
        {
          facilities: [...UNLISTED_FACILITIES, BIG_CREEK].sort(),
          tours: UNLISTED_TOURS,
          areas: [],
        }[what],
      );
      for (const [id] of real[what]) expect(after[what].get(id)).toBe(before[what].get(id));
    }
    const { data } = await call(getFacilitiesTool, { facility_ids: UNLISTED_FACILITIES });
    expect(data.facilities).toHaveLength(3);
    for (const facility of data.facilities) {
      expect(facility.listed).toBe(false);
      expect(facility).not.toHaveProperty('booking_url');
    }
    // A campsite's page goes with its campground's.
    const { '/campground/sitemap1.xml.gz': _, ...rest } = REAL_PAGES;
    publishPages(directory.mirrorDir, { ...rest, '/campground/sitemap1.xml.gz': [] });
    const inLookRock = { facility_ids: ['10207636'], campsite_ids: [], limit: 3 };
    const sites = (await call(findCampsitesTool, inLookRock)).data;
    expect(sites.campsites).toHaveLength(3);
    for (const site of sites.campsites) expect(site).not.toHaveProperty('booking_url');
  });
});

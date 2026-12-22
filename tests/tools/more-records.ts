/**
 * @fileoverview Published rows the fixture export lacks, for the facility,
 * permit, tour, area, and history tools. `more-records/` holds them as cut from
 * the RIDB daily export of 2026-12-21, with phone numbers and email addresses
 * replaced; {@link withMoreRecords} adds them to the fixture's tables.
 *
 * | Record | Why it is here |
 * |:--|:--|
 * | 0761fcb1… Coconino tree permits, VR1400193 Moab venue, 10166920 Munising Falls visitor center | The kinds the fixture lacks |
 * | 10086745 Yosemite Ticketed Entry | Reservable, and without a page in December |
 * | 251982 Rogue River | A lottery with no permit rows |
 * | 234652 Half Dome | A lottery permit with one entry |
 * | 10000330 Wild Cow Springs | Every long section, and a stay limit |
 * | 10404057 Lost Meadow | First site created after the fiscal year |
 * | 233266 Blanchard Springs, tours 101, 122, 124 | Placeholder steps on a cave crawl, placeholder minutes |
 * | 234787 Chimney Rock, tours 2, 45, 142, 1008 | Placeholder steps on accessible tours, a walk of 0 miles |
 * | Areas 2895 Pictured Rocks, 16330 Moab | Parents of the above; Moab has a stay limit |
 * @module tests/tools/more-records
 */

import { readdirSync, readFileSync } from 'node:fs';
import type { FixtureEdits, FixtureTable } from '../fixtures/export-fixture.js';

const FOLDER = new URL('./more-records/', import.meta.url);

const withoutHeader = (csv: string) => csv.slice(csv.indexOf('\n') + 1);

/** The edits that add these rows, then apply `edits` to the same tables. */
export function withMoreRecords(edits: FixtureEdits = {}): FixtureEdits {
  const added = new Map(
    readdirSync(FOLDER).map((file) => [
      file.replace('.csv', '') as FixtureTable,
      withoutHeader(readFileSync(new URL(file, FOLDER), 'utf8')),
    ]),
  );
  const tables = new Set([...added.keys(), ...(Object.keys(edits) as FixtureTable[])]);
  return Object.fromEntries(
    [...tables].map((table) => [
      table,
      (csv: string) => {
        const text = csv + (added.get(table) ?? '');
        return edits[table]?.(text) ?? text;
      },
    ]),
  );
}

/**
 * The pages these records and the fixture's had on 2026-12-22, by sitemap file.
 * Facilities 10086745, 233260, 238992, and AP22173 had none, nor did tours 2,
 * 45, 97, 101, 108, 109, 122, 124, 142, and 1008.
 */
export const REAL_PAGES: Readonly<Record<string, readonly string[]>> = {
  '/activitypass/sitemap1.xml.gz': ['/activitypass/22e27bba-f6a1-11ea-ab86-ea94e31cc891'],
  '/campground/sitemap1.xml.gz': [
    '/camping/campgrounds/250001',
    '/camping/campgrounds/10060971',
    '/camping/campgrounds/10004589',
    '/camping/campgrounds/10158475',
    '/camping/campgrounds/10314707',
    '/camping/campgrounds/10207636',
    '/camping/campgrounds/10404057',
    '/camping/campgrounds/233552',
    '/camping/campgrounds/232147',
    '/camping/campgrounds/232447',
    '/camping/campgrounds/258617',
    '/camping/poi/239049',
    '/camping/poi/10000330',
  ],
  '/cemeteryandmemorial/sitemap1.xml.gz': ['/camping/poi/210635'],
  '/facility/sitemap1.xml.gz': ['/camping/poi/256494'],
  '/permit/sitemap1.xml.gz': [
    '/permits/233396',
    '/permits/233273',
    '/permits/445863',
    '/permits/234652',
    '/permits/251982',
  ],
  '/recarea/sitemap1.xml.gz': [
    '/gateways/2616',
    '/gateways/1024',
    '/gateways/1092',
    '/gateways/1050',
    '/gateways/1052',
    '/gateways/2739',
    '/gateways/1064',
    '/gateways/2818',
    '/gateways/16822',
    '/gateways/2895',
    '/gateways/2907',
    '/gateways/1085',
    '/gateways/2991',
    '/gateways/130',
    '/gateways/2649',
    '/gateways/16330',
    '/gateways/273',
    '/gateways/450',
    '/gateways/3120',
  ],
  '/ticketfacility/sitemap1.xml.gz': [
    '/ticket/facility/233266',
    '/ticket/facility/234787',
    '/ticket/facility/234640',
  ],
  '/timedentry/sitemap1.xml.gz': ['/timed-entry/10086910'],
  '/timedentry_tour/sitemap1.xml.gz': [
    '/timed-entry/10086910/ticket/10086911',
    '/timed-entry/10086910/ticket/10086912',
  ],
  '/tour/sitemap1.xml.gz': [
    '/ticket/234640/ticket/219',
    '/ticket/234640/ticket/92',
    '/ticket/234640/ticket/185',
    '/ticket/234640/ticket/98',
    '/ticket/234640/ticket/1012',
    '/ticket/234640/ticket/106',
    '/ticket/234640/ticket/115',
    '/ticket/234640/ticket/100',
    '/ticket/234640/ticket/99',
    '/ticket/234640/ticket/93',
    '/ticket/234640/ticket/95',
    '/ticket/234640/ticket/107',
    '/ticket/234640/ticket/105',
    '/ticket/234640/ticket/91',
    '/ticket/234640/ticket/94',
    '/ticket/234640/ticket/104',
    '/ticket/234640/ticket/96',
  ],
  '/treepermit/sitemap1.xml.gz': ['/tree-permits/0761fcb1-ebb8-11ea-895c-7e0f799b6940'],
  '/venuereservations/sitemap1.xml.gz': ['/venues/VR1400193'],
  '/visitorcenter/sitemap1.xml.gz': ['/camping/poi/10166920'],
};

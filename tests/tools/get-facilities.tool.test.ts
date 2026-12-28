/**
 * @fileoverview Tests for `recreation_get_facilities` over the fixture directory
 * and `more-records/`. Expected values were read off the published CSV rows.
 * Every successful call also checks `content[]` against `structuredContent`; see
 * `harness.ts`.
 * @module tests/tools/get-facilities.tool.test
 */

import { describe, expect, it } from 'vitest';
import { getFacilitiesTool } from '@/mcp-server/tools/definitions/get-facilities.tool.js';
import type { FacilitySection } from '@/services/query/facility-query.js';
import {
  addCampgrounds,
  appendRows,
  call,
  factsOf,
  fail,
  publishPages,
  records,
  useDirectory,
} from './harness.js';
import { REAL_PAGES, withMoreRecords } from './more-records.js';

const get = (facility_ids: string[], sections?: FacilitySection[]) =>
  call(getFacilitiesTool, { facility_ids, ...(sections && { sections }) });
const getOne = async (id: string, sections?: FacilitySection[]) => {
  const { data, text } = await get([id], sections);
  expect(data.facilities).toHaveLength(1);
  return { facility: data.facilities[0] as (typeof data.facilities)[number], text };
};

const WILD_COW = '10000330';
const LOOK_ROCK = '10207636';
const MAMMOTH_CAVE = '234640';

/** The fields each section adds, on a record that publishes all of them. */
const SECTION_FIELDS: Record<FacilitySection, string[]> = {
  description: ['description'],
  directions: ['directions'],
  fees: ['fees'],
  accessibility: ['accessibility'],
  contact: ['addresses', 'email', 'phone'],
  activities: ['activities'],
  links: ['links'],
  sites: ['site_summary'],
};
const SECTIONS = Object.keys(SECTION_FIELDS) as FacilitySection[];

describe('recreation_get_facilities', () => {
  const directory = useDirectory(withMoreRecords());

  it('reads one record in full', async () => {
    const { facility, text } = await getOne(WILD_COW);
    expect(facility).toMatchObject({
      facility_id: WILD_COW,
      name: 'Wild Cow Springs Campground',
      kind: 'campground',
      raw_type: 'Campground',
      agency: 'BLM',
      states: ['AZ'],
      state_source: 'coordinates',
      latitude: 35.0613,
      longitude: -113.86918,
      reservable: false,
      entry_count: 0,
      tour_count: 0,
      stay_limit: '14 days',
      last_updated: '2026-02-25',
      fees: '$8/night for individual campsites  \n$20/night for group campsites',
      accessibility: 'Accessible camp and picnic site and vault toilet',
      phone: '555-555-0100',
      email: 'office@example.org',
      addresses: [
        {
          type: 'Default',
          street: 'Kingman Field Office, 2755 Mission Boulevard',
          city: 'Kingman',
          state: 'AZ',
          postal_code: '86401',
          country: 'USA',
        },
      ],
      links: [],
      site_summary: { site_count: 0, by_type: {}, loops: [] },
    });
    expect(facility.description).toMatch(
      /^Wild Cow Springs Campground is situated in a grove of oak/,
    );
    expect(facility.directions).toMatch(/^From Kingman, travel 14 miles/);
    expect(facility.activities).toContainEqual({ activity_id: '14', name: 'HIKING' });
    // Its parent area isn't in the export, and nobody can book it.
    expect(facility).not.toHaveProperty('area');
    expect(facility).not.toHaveProperty('bookings_fy');
    expect(facility).not.toHaveProperty('email_withheld');

    const [record = ''] = records(text);
    expect(factsOf(record)).toMatchObject({
      'Stay limit': '14 days',
      'Last updated': '2026-02-25',
      Phone: '555-555-0100',
      Email: 'office@example.org',
      Links: 'none published',
      Sites: '0',
    });
    for (const label of ['Description', 'Directions', 'Fees', 'Accessibility', 'Addresses']) {
      expect(record).toContain(`\n**${label}**\n\n`);
    }
  });

  it.each(SECTIONS)('returns only the section asked for: %s', async (section) => {
    const { facility: row } = await getOne(WILD_COW, [section]);
    const every = SECTIONS.flatMap((name) => SECTION_FIELDS[name]);
    expect(every.filter((field) => field in row).sort()).toEqual(SECTION_FIELDS[section]);
    // These come with every record.
    expect(row).toMatchObject({ stay_limit: '14 days', last_updated: '2026-02-25' });
  });

  it('leaves no trace of an unasked section in the text', async () => {
    const { text } = await getOne(WILD_COW, ['fees']);
    expect(text).toContain('**Fees**');
    expect(text).not.toMatch(
      /\*\*(?:Description|Directions|Accessibility|Phone|Addresses|Activities|Links|Sites)\b/,
    );
  });

  it('takes several sections, however they are written, and none as all', async () => {
    const some = await call(getFacilitiesTool, {
      facility_ids: [WILD_COW],
      sections: [' Fees ', '', 'CONTACT', 'fees'],
    });
    expect(some.data.facilities[0]).toHaveProperty('fees');
    expect(some.data.facilities[0]).toHaveProperty('phone');
    expect(some.data.facilities[0]).not.toHaveProperty('description');
    const none = (await getOne(WILD_COW, [])).facility;
    for (const field of Object.values(SECTION_FIELDS).flat()) expect(none).toHaveProperty(field);
  });

  it('returns an empty list for a list section with nothing in it, and says so', async () => {
    const { facility, text } = await getOne('445863', ['contact', 'activities', 'links', 'sites']);
    expect(facility).toMatchObject({
      addresses: [],
      activities: [],
      links: [],
      site_summary: { site_count: 0, by_type: {}, loops: [] },
    });
    expect(facility).not.toHaveProperty('phone');
    expect(facility).not.toHaveProperty('email');
    expect(factsOf(records(text)[0] ?? '')).toMatchObject({
      Addresses: 'none published',
      Activities: 'none published',
      Links: 'none published',
      Sites: '0',
    });
  });

  it('keeps the order asked, once each, beside the IDs it lacks', async () => {
    const { data, text } = await get(['233273', 'nope', '10166920', ' 233273 ', 'AP22173', 'nada']);
    expect(data.facilities.map(({ facility_id }) => facility_id)).toEqual([
      '233273',
      '10166920',
      'AP22173',
    ]);
    expect(data.not_found).toEqual(['nope', 'nada']);
    expect(data.notice).toContain(
      'No facility has the ID nope or nada; recreation_find_facilities returns the IDs to pass.',
    );
    expect(text).toContain('**Found:** 3 · **Not found:** nope, nada');
  });

  it('says what an ID that names no facility names instead', async () => {
    // 1092 is Coconino National Forest and 106 the Frozen Niagara tour.
    const { data } = await get(['1092', '106']);
    expect(data).toMatchObject({ facilities: [], not_found: ['1092', '106'] });
    expect(data.notice).toBe(
      'No facility has the ID 1092 or 106; recreation_find_facilities returns the IDs to pass. 1092 is an area_id. 106 is a tour_id (facility 234640). Pass a tour_id in tour_ids of recreation_find_tours.',
    );
    // Colchuck Zone, an entry of the Enchantments permit, and a site at Upper Pines.
    const others = await get(['29', '100']);
    expect(others.data.notice).toContain('29 is an entry_id (facility 233273)');
    expect(others.text).toContain(
      'Pass an entry_id in entry_ids of recreation_find_permit_entries.',
    );
    expect(others.data.notice).toContain(
      '100 is a tour_id (facility 234640) and a campsite_id (facility 232447). Pass a campsite_id in campsite_ids of recreation_find_campsites.',
    );
  });

  it('sends a facility the export lacks to the history that has it', async () => {
    // A vehicle permit with bookings and a page, and no row of its own.
    const { data } = await get(['250848', '249978', 'nope']);
    expect(data.not_found).toEqual(['250848', '249978', 'nope']);
    expect(data.notice).toBe(
      "RIDB's export has no record of 250848 or 249978; recreation_get_booking_history still answers for them. No facility has the ID nope; recreation_find_facilities returns the IDs to pass.",
    );
  });

  it('says nothing was missing when nothing was', async () => {
    const { data, text } = await get(['10166920']);
    expect(data.not_found).toEqual([]);
    expect(data).not.toHaveProperty('notice');
    expect(text).toContain('**Not found:** none');
  });

  it.each<[kind: string, id: string, expected: Record<string, unknown>]>([
    [
      'campground',
      LOOK_ROCK,
      { raw_type: 'Campground', bookings_fy: 1_770, last_updated: '2026-08-14' },
    ],
    ['permit', '233273', { raw_type: 'Permit', entry_count: 5, bookings_fy: 4_456 }],
    ['timed_entry', '10086910', { raw_type: 'Timed Entry', tour_count: 2, bookings_fy: 567_485 }],
    ['ticket', MAMMOTH_CAVE, { raw_type: 'Ticket Facility', tour_count: 20, bookings_fy: 176_928 }],
    ['day_pass', 'AP22173', { coordinates_source: 'corrected', longitude: -111.415075 }],
    ['tree_permit', '0761fcb1-ebb8-11ea-895c-7e0f799b6940', { raw_type: 'Tree Permit' }],
    [
      'venue',
      'VR1400193',
      { agency: 'BLM', area: { area_id: '16330', name: 'Moab Field Office (BLM)' } },
    ],
    ['visitor_center', '10166920', { raw_type: 'Visitor Center', reservable: false }],
    ['other', '210635', { raw_type: 'Cemetery and Memorial', states: [] }],
  ])('reads a %s', async (kind, id, expected) => {
    expect((await getOne(id)).facility).toMatchObject({ facility_id: id, kind, ...expected });
  });

  it('counts public sites by type and by loop, in natural order', async () => {
    const summary = (await getOne(LOOK_ROCK, ['sites'])).facility.site_summary;
    expect(summary?.site_count).toBe(68);
    const byType = Object.values(summary?.by_type ?? {});
    expect(byType.reduce((sum, count) => sum + count, 0)).toBe(68);
    const { facility, text } = await getOne('10404057', ['sites']);
    expect(facility.site_summary).toEqual({
      site_count: 1,
      by_type: { standard: 1 },
      loops: [{ name: 'Lost Meadow', count: 1 }],
    });
    expect(text).toContain('**Sites:** 1 · **By type:** standard 1 · **Loops:** Lost Meadow (1)');
  });

  it('puts the physical address first', async () => {
    const { facility } = await getOne(LOOK_ROCK, ['contact']);
    expect(facility.addresses?.map(({ city, type }) => [type, city])).toEqual([
      ['Physical', 'Walland'],
      ['Mailing', 'Townsend'],
    ]);
  });

  it('lists a link repeated twelve times once', async () => {
    expect((await getOne('10166920', ['links'])).facility.links).toEqual([
      {
        title: 'Munising Falls Visitor Center Official Website',
        url: 'https://www.nps.gov/piro/planyourvisit/visitorcenters.htm',
        type: 'Official Web Site',
      },
    ]);
  });

  it('doesn’t read a yes or no as an accessibility note, and keeps a phrase', async () => {
    expect((await getOne(MAMMOTH_CAVE)).facility).not.toHaveProperty('accessibility'); // `Y`
    expect((await getOne('10166920')).facility).not.toHaveProperty('accessibility'); // `No`
    expect((await getOne('210635')).facility.accessibility).toMatch(/^The cemetery is open daily/);
  });

  it('says where a permit’s entry points are when RIDB has none, one and many', async () => {
    const one = (await get(['445863', '233273'])).data.notice;
    expect(one).toBe(
      'RIDB publishes no entry points for "Enchantment Permit Area Daily Lottery" (445863); look for them at its booking_url.',
    );
    // The page it points to is on the record.
    expect((await getOne('445863')).facility.booking_url).toBe(
      'https://www.recreation.gov/permits/445863',
    );
    expect((await get(['233273', '10207636'])).data).not.toHaveProperty('notice');
  });

  it('accepts a number for an all-digit ID, and one ID outside a list', async () => {
    const { data } = await call(getFacilitiesTool, {
      facility_ids: 232147,
      sections: ['fees'],
    });
    expect(data.facilities[0]).toMatchObject({ facility_id: '232147', name: 'PINEGROVE' });
  });

  it('reads 50 IDs, counted once repeats and blanks are gone', async () => {
    const fifty = Array.from({ length: 50 }, (_, i) => `x${i}`);
    const { data, text } = await get([...fifty, 'x0', '', '  ']);
    expect(data.not_found).toEqual(fifty);
    expect(data).not.toHaveProperty('unread_facility_ids');
    expect(text).not.toContain('Unread facility IDs');
    expect(data.notice).not.toContain('were read');
  });

  it('reads the first 50 of a longer list, and names the rest for another call', async () => {
    const unknown = Array.from({ length: 49 }, (_, i) => `x${i}`);
    const asked = [...unknown, WILD_COW, 'x0', '', MAMMOTH_CAVE, 'x49'];
    const { data, text } = await get(asked, ['fees']);
    expect(data.facilities.map(({ facility_id }) => facility_id)).toEqual([WILD_COW]);
    // An ID that wasn't read is never called unknown.
    expect(data.not_found).toEqual(unknown);
    expect(data.unread_facility_ids).toEqual([MAMMOTH_CAVE, 'x49']);
    expect(data.notice).toContain(
      `The first 50 of 52 facility_ids were read. Pass the other 2 in another call: ${MAMMOTH_CAVE}, x49.`,
    );
    expect(text).toContain(`**Unread facility IDs:** ${MAMMOTH_CAVE}, x49`);
    const rest = await get(data.unread_facility_ids ?? [], ['fees']);
    expect(rest.data.facilities.map(({ facility_id }) => facility_id)).toEqual([MAMMOTH_CAVE]);
    expect(rest.data.not_found).toEqual(['x49']);
  });

  it.each<[what: string, input: unknown, field: string]>([
    ['no IDs', {}, 'facility_ids'],
    ['an empty list', { facility_ids: [] }, 'facility_ids'],
    ['only blanks', { facility_ids: ['', ' '] }, 'facility_ids'],
    ['an unknown section', { facility_ids: ['233273'], sections: ['photos'] }, 'sections'],
  ])('refuses %s, by name', async (_what, input, field) => {
    const { code, message } = await fail(getFacilitiesTool, input);
    expect(code).toBe(-32602);
    expect(message).toContain(field);
  });

  // Last, since it changes the page lists the suite serves.
  it('returns an unlisted record when asked by ID, without a page or a pointer to one', async () => {
    publishPages(directory.mirrorDir, REAL_PAGES);
    const { data } = await get(['10086745', '233273']);
    expect(data.facilities.map(({ facility_id, listed }) => [facility_id, listed])).toEqual([
      ['10086745', false],
      ['233273', true],
    ]);
    expect(data.facilities[0]).not.toHaveProperty('booking_url');
    expect(data.sitemap_date).toBe('2026-12-22');
  });
});

describe('recreation_get_facilities over text that looks like markup', () => {
  const STAY = 'Day use | only.\n\n# 14 *days* elsewhere';
  useDirectory(
    withMoreRecords({
      Facilities: appendRows([
        {
          FacilityID: 'host',
          FacilityName: 'Host_Camp *new*\nLoop',
          FacilityTypeDescription: 'Permit',
          FacilityDescription:
            '<h3>Rules | *all*</h3><p>Pay <b>$5</b> &lt;cash&gt; at [the gate]</p>',
          FacilityUseFeeDescription: 'None listed',
          FacilityDirections: ' NONE ',
          FacilityPhone: 'N/A',
          FacilityEmail: 'camp.host@gmail.com',
          FacilityLatitude: '0',
          FacilityLongitude: '0',
          StayLimit: STAY,
          Reservable: 'true',
          Enabled: 'true',
        },
        {
          FacilityID: 'second',
          FacilityName: 'Second Permit',
          FacilityTypeDescription: 'Permit',
          FacilityLatitude: '0',
          FacilityLongitude: '0',
          Reservable: 'true',
          Enabled: 'true',
        },
      ]),
      Links: appendRows([
        {
          LinkID: 'l1',
          LinkType: 'Map | *trail*',
          EntityID: 'host',
          EntityType: 'Asset',
          Title: 'Loop [A] | *map*',
          URL: 'https://example.org/a_(b)?x=1&y=<2>',
        },
        {
          LinkID: 'l2',
          EntityID: 'host',
          EntityType: 'Asset',
          URL: 'https://example.org/untitled',
        },
        { LinkID: 'l3', EntityID: 'host', EntityType: 'Asset', URL: 'javascript:alert(1)' },
      ]),
      FacilityAddresses: appendRows([
        {
          FacilityAddressID: 'a1',
          FacilityID: 'host',
          FacilityAddressType: 'Physical',
          FacilityStreetAddress1: 'Site #4 | *rear*',
          City: 'Bend',
          AddressStateCode: 'OREGON',
          PostalCode: '97701',
        },
      ]),
    }),
  );

  it('keeps every value whole on both surfaces', async () => {
    const { facility, text } = await getOne('host');
    expect(facility).toMatchObject({
      name: 'Host_Camp *new*\nLoop',
      stay_limit: STAY,
      fees: 'None listed',
      states: ['OR'],
      addresses: [
        {
          type: 'Physical',
          street: 'Site #4 | *rear*',
          city: 'Bend',
          state: 'OR',
          postal_code: '97701',
        },
      ],
      links: [
        {
          title: 'Loop [A] | *map*',
          url: 'https://example.org/a_(b)?x=1&y=<2>',
          type: 'Map | *trail*',
        },
        { url: 'https://example.org/untitled' },
      ],
    });
    expect(facility.description).toBe(
      '### Rules \\| \\*all\\*\n\nPay **$5** \\<cash> at \\[the gate\\]',
    );
    expect(text).toMatch(/^### Host_Camp \\\*new\\\* Loop$/m);
    expect(text).toContain(String.raw`Day use \| only.`);
    expect(text).toContain(String.raw`\# 14 \*days\* elsewhere`);
    expect(text).toContain(
      String.raw`- [Loop \[A\] \| \*map\*](<https://example.org/a_(b)?x=1&y=\<2\>>) · Map \| \*trail\*`,
    );
    expect(text).toContain('- [https://example.org/untitled](<https://example.org/untitled>)');
    expect(text).not.toContain('javascript');
  });

  it('drops a personal address and says it did, on both surfaces', async () => {
    const { facility, text } = await getOne('host', ['contact']);
    expect(facility).toMatchObject({ email_withheld: true });
    expect(facility).not.toHaveProperty('email');
    expect(factsOf(records(text)[0] ?? '')).toMatchObject({ 'Email withheld': 'yes' });
    expect(text).not.toContain('gmail');
    // Not asked for, not mentioned.
    expect((await getOne('host', ['fees'])).facility).not.toHaveProperty('email_withheld');
  });

  it('reads NONE and N/A as nothing published', async () => {
    const { facility } = await getOne('host');
    expect(facility).not.toHaveProperty('directions');
    expect(facility).not.toHaveProperty('phone');
  });

  it('names two permits without entries, and the name of one that has a line break', async () => {
    expect((await get(['host', 'second'])).data.notice).toBe(
      'RIDB publishes no entry points for "Host_Camp *new* Loop" (host) and "Second Permit" (second); look for them at their booking_url pages.',
    );
  });
});

describe('recreation_get_facilities on a campground with loops', () => {
  useDirectory(
    addCampgrounds([
      {
        id: 'loops',
        name: 'Loop Camp',
        sites: [
          { id: 's1', name: '1', loop: 'Loop 10' },
          { id: 's2', name: '2', loop: 'Loop 2' },
          { id: 's3', name: '3', loop: 'Loop 2', type: 'YURT' },
          { id: 's4', name: '4' },
          { id: 's5', name: '5', type: 'MANAGEMENT', loop: 'Office' },
        ],
      },
      {
        id: 'spellings',
        name: 'Twice-Typed Camp',
        sites: [
          { id: 't1', name: '1', loop: 'Loop 2 Meadow' },
          { id: 't2', name: '2', loop: 'Loop 2 MEADOW' },
          { id: 't3', name: '3', loop: 'Loop 2 MEADOW', type: 'YURT' },
          { id: 't4', name: '4', loop: 'Loop  1' },
        ],
      },
    ]),
  );

  it('leaves out held-back sites, and a site without a loop from the loops', async () => {
    expect((await getOne('loops', ['sites'])).facility.site_summary).toEqual({
      site_count: 4,
      by_type: { standard: 3, yurt: 1 },
      loops: [
        { name: 'Loop 2', count: 2 },
        { name: 'Loop 10', count: 1 },
      ],
    });
  });

  it('counts a loop RIDB types in two letter cases once, by the spelling most sites have', async () => {
    expect((await getOne('spellings', ['sites'])).facility.site_summary?.loops).toEqual([
      { name: 'Loop  1', count: 1 },
      { name: 'Loop 2 MEADOW', count: 3 },
    ]);
  });
});

/**
 * @fileoverview Tests for `recreation_find_permit_entries` over the fixture
 * directory and `more-records/`: 13 entries under 5 permits. Expected values were
 * read off the published CSV rows. Every successful call also checks `content[]`
 * against `structuredContent`; see `harness.ts`.
 * @module tests/tools/find-permit-entries.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { findPermitEntriesTool } from '@/mcp-server/tools/definitions/find-permit-entries.tool.js';
import { getBookingHistoryTool } from '@/mcp-server/tools/definitions/get-booking-history.tool.js';
import {
  appendRows,
  call,
  factsOf,
  fail,
  publishPages,
  records,
  recoveryOf,
  useDirectory,
} from './harness.js';
import { REAL_PAGES, withMoreRecords } from './more-records.js';

type ToolInput = z.input<typeof findPermitEntriesTool.input>;
/** `facility_ids` has a default, which its preprocess step hides from the type. */
type Input = Partial<ToolInput>;

const find = (input: Input) => call(findPermitEntriesTool, input as ToolInput);
const ids = async (input: Input) =>
  (await find({ limit: 100, ...input })).data.entries.map(({ entry_id }) => entry_id);
const sortedIds = async (input: Input) => (await ids(input)).sort();
const noticeOf = async (input: Input) => (await find(input)).data.notice ?? '';

const ADVANCED_LOTTERY = '233273';
const DAILY_LOTTERY = '445863';
const BOUNDARY_WATERS = '233396';
const OLD_WHITNEY = '233260';
const LOOK_ROCK = '10207636';

describe('recreation_find_permit_entries', () => {
  const directory = useDirectory(withMoreRecords());

  it('lists a permit’s zones by name, each with the permit’s page', async () => {
    const { data } = await find({ facility_ids: [ADVANCED_LOTTERY] });
    expect(data.entries.map(({ entry_id, name, type }) => [entry_id, name, type])).toEqual([
      ['29', 'Colchuck Zone', 'Entry Point - Zone 3'],
      ['30', 'Core Enchantment Zone', 'Entry Point - Zone 1'],
      ['28', 'Eightmile/Caroline Zone', 'Entry Point - Zone 5'],
      ['23', 'Snow Zone', 'Entry Point - Zone 2'],
      ['27', 'Stuart  Zone', 'Entry Point - Zone 4'],
    ]);
    for (const entry of data.entries) {
      expect(entry).toMatchObject({
        facility_id: ADVANCED_LOTTERY,
        facility_name: 'Enchantment Permit Area Advanced Lottery',
        booking_url: 'https://www.recreation.gov/permits/233273',
      });
    }
    expect(data).toMatchObject({
      total: 5,
      hidden_unlisted: 0,
      sorted_by: 'name',
      applied_filters: { facility_ids: [ADVANCED_LOTTERY] },
      data_as_of: '2026-12-21',
    });
    expect(data).not.toHaveProperty('next_offset');
  });

  it('carries every attribute an entry publishes, under its own label', async () => {
    const { data, text } = await find({ query: 'JM35' });
    expect(data.entries).toHaveLength(1);
    const [entry] = data.entries;
    expect(entry).toMatchObject({
      entry_id: '166',
      facility_id: OLD_WHITNEY,
      facility_name: '(OLD) Mt. Whitney (OLD)',
      name: 'JM35',
      type: 'Entry Point',
      zone: 'Mt. Whitney Trail',
      district: 'John Muir',
      town: 'Lone Pine - John Muir',
      parking:
        'Parking is available at Whitney Portal. Frequently during summer, all parking spaces are occupied. Please car pool whenever possible. The picknick area parking is not for hikers.',
    });
    // The short text, then the long one, which doesn't repeat it.
    expect(entry?.description).toMatch(
      /^The classic Mt\.Whitney trail\.\n\nThe Mount Whitney trail is a non-technical/,
    );
    expect(entry?.directions).toMatch(/^From Lone Pine, CA, travel 13 miles west/);
    expect(entry?.important_information).toMatch(/^\*\*General Notes:\*\*/);
    // Published as 0,0.
    expect(entry).not.toHaveProperty('latitude');
    expect(entry).not.toHaveProperty('longitude');

    const [record = ''] = records(text);
    expect(factsOf(record)).toMatchObject({
      'Entry ID': '166',
      Permit: '(OLD) Mt. Whitney (OLD)',
      'Facility ID': OLD_WHITNEY,
      Type: 'Entry Point',
      Zone: 'Mt. Whitney Trail',
      District: 'John Muir',
      Town: 'Lone Pine - John Muir',
    });
    for (const label of ['Description', 'Important information', 'Directions', 'Parking']) {
      expect(record).toContain(`\n**${label}**\n\n`);
    }
  });

  it('leaves out what an entry doesn’t publish', async () => {
    const { data } = await find({ query: 'snow zone', facility_ids: [ADVANCED_LOTTERY] });
    expect(data.entries[0]).toMatchObject({
      entry_id: '23',
      district: 'Alpine Lakes',
      latitude: 47.710944,
      longitude: -120.708056,
    });
    for (const field of ['zone', 'town', 'directions', 'parking']) {
      expect(data.entries[0]).not.toHaveProperty(field);
    }
    expect(data.entries[0]?.important_information).toContain('**NO STOCK ALLOWED IN THIS ZONE.**');
  });

  it('reads a typed-out NONE as nothing published', async () => {
    const { data } = await find({ query: 'YOS5' });
    expect(data.entries[0]).toMatchObject({ entry_id: '688', description: 'EXIT ONLY' });
    expect(data.entries[0]).not.toHaveProperty('directions');
  });

  describe('sections', () => {
    /** Everything the entry JM35 publishes but its four texts. */
    const JM35 = {
      entry_id: '166',
      facility_id: OLD_WHITNEY,
      facility_name: '(OLD) Mt. Whitney (OLD)',
      name: 'JM35',
      type: 'Entry Point',
      zone: 'Mt. Whitney Trail',
      district: 'John Muir',
      town: 'Lone Pine - John Muir',
      booking_url: 'https://www.recreation.gov/permits/233260',
    };
    const TEXTS = [
      ['description', 'Description', /^The classic Mt\.Whitney trail\./],
      ['important_information', 'Important information', /^\*\*General Notes:\*\*/],
      ['directions', 'Directions', /^From Lone Pine, CA/],
      ['parking', 'Parking', /^Parking is available at Whitney Portal\./],
    ] as const;
    const labelsIn = (text: string) =>
      TEXTS.map(([, label]) => label).filter((label) => text.includes(`**${label}**`));

    it('basics alone lists entries without their texts, on both surfaces', async () => {
      const { data, text } = await find({ query: 'JM35', sections: ['basics'] });
      expect(data.entries).toEqual([JM35]);
      expect(labelsIn(text)).toEqual([]);
      expect(text).not.toMatch(/^>/m);
      expect(factsOf(records(text)[0] ?? '')).toMatchObject({ 'Entry ID': '166', Zone: JM35.zone });
    });

    it.each(TEXTS)(
      '%s brings that text alone, beside the basics',
      async (field, label, opening) => {
        const { data, text } = await find({ query: 'JM35', sections: [field] });
        expect(data.entries).toEqual([{ ...JM35, [field]: expect.stringMatching(opening) }]);
        expect(labelsIn(text)).toEqual([label]);
      },
    );

    it('combine, basics adding nothing, in any spelling', async () => {
      const { data, text } = await find({
        query: 'JM35',
        sections: ['basics', 'Important Information', 'parking', ''] as never,
      });
      expect(Object.keys(data.entries[0] ?? {}).sort()).toEqual(
        [...Object.keys(JM35), 'important_information', 'parking'].sort(),
      );
      expect(labelsIn(text)).toEqual(['Important information', 'Parking']);
    });

    it('left blank, return every text', async () => {
      for (const sections of [[], [''], ' ']) {
        const { data, text } = await find({ query: 'JM35', sections: sections as never });
        expect(data.entries[0]).toMatchObject({ parking: expect.any(String) });
        expect(labelsIn(text)).toHaveLength(4);
      }
    });

    it('change neither what a query searches nor what is counted', async () => {
      // Two Boundary Waters entries name a paddle, only in their descriptions.
      const { data } = await find({ state: 'MN', query: 'paddle', sections: ['basics'], limit: 1 });
      expect(data).toMatchObject({ total: 2, next_offset: 1, sorted_by: 'relevance' });
      expect(data.entries[0]).not.toHaveProperty('description');
      expect(data.applied_filters).toEqual({ state: 'MN', query: 'paddle' });
      const { per_facility } = (
        await find({ facility_ids: [ADVANCED_LOTTERY], sections: ['parking'] })
      ).data;
      expect(per_facility[0]?.entries_published).toBe(5);
    });

    it('are refused when unknown, and give no scope of their own', async () => {
      const unknown = await fail(findPermitEntriesTool, { state: 'MN', sections: ['rules'] });
      expect(unknown.data.reason).toBe('invalid_arguments');
      expect(unknown.message).toContain('sections');
      const { data } = await fail(findPermitEntriesTool, { sections: ['basics'] });
      expect(data.reason).toBe('scope_missing');
    });
  });

  it('takes entry IDs alone and keeps matches on other pages out of the notice', async () => {
    expect(await ids({ entry_ids: ['2'] })).toEqual(['2']);
    const input = { entry_ids: [' 23 ', '29', '', '23', '106', 'gone'], limit: 1 };
    for (const [offset, expected] of [
      [0, ['29']],
      [1, ['23']],
      [2, []],
    ] as const) {
      const { data } = await find({ ...input, offset });
      expect(data).toMatchObject({
        total: 2,
        per_facility: [],
        applied_filters: { entry_ids: ['23', '29', '106', 'gone'] },
      });
      expect(data.entries.map(({ entry_id }) => entry_id)).toEqual(expected);
      expect(data.notice).toContain('no entry with the ID 106 or gone.');
      expect(data.notice).toContain('Pass a tour_id in tour_ids of recreation_find_tours.');
      expect(data.notice).not.toContain('Filtered out');
      if (offset === 2) expect(data.notice).toContain('Offset 2 is past the end');
    }
  });

  it('intersects entry IDs with the permit, state and search before selecting texts', async () => {
    const { data, text } = await find({
      entry_ids: ['1', '2', '29'],
      facility_ids: [BOUNDARY_WATERS],
      query: 'paddle',
      state: 'MN',
      sections: ['basics'],
    });
    expect(data.entries).toMatchObject([{ entry_id: '1' }]);
    expect(text).not.toContain('**Description**');
    expect(data.notice).toContain('Filtered out entry IDs: 2 and 29.');
    expect(data.per_facility).toMatchObject([{ entries_published: 3 }]);
    expect(await noticeOf({ entry_ids: ['1'], facility_ids: [ADVANCED_LOTTERY] })).toContain(
      'Without facility_ids, 1 matches.',
    );
  });

  it('answers per ID, in the order asked, a lottery beside one without entries', async () => {
    const { data, text } = await find({
      facility_ids: [DAILY_LOTTERY, 'nope', ADVANCED_LOTTERY, LOOK_ROCK, ` ${DAILY_LOTTERY} `],
    });
    expect(data.per_facility).toEqual([
      {
        facility_id: DAILY_LOTTERY,
        found: true,
        name: 'Enchantment Permit Area Daily Lottery',
        entries_published: 0,
        booking_url: 'https://www.recreation.gov/permits/445863',
      },
      { facility_id: 'nope', found: false, entries_published: 0 },
      {
        facility_id: ADVANCED_LOTTERY,
        found: true,
        name: 'Enchantment Permit Area Advanced Lottery',
        entries_published: 5,
        booking_url: 'https://www.recreation.gov/permits/233273',
      },
      {
        facility_id: LOOK_ROCK,
        found: true,
        name: 'Look Rock Campground',
        entries_published: 0,
        booking_url: 'https://www.recreation.gov/camping/campgrounds/10207636',
      },
    ]);
    expect(data.total).toBe(5);
    expect(text).toContain('- **Facility ID:** nope · **Found:** no · **Entries published:** 0');
    expect(data.notice).toContain('No facility has the ID nope;');
    expect(data.notice).toContain(
      'RIDB publishes no entries for "Enchantment Permit Area Daily Lottery" (445863) and "Look Rock Campground" (10207636); use the booking_url in per_facility, and recreation_get_booking_history for demand.',
    );
  });

  it('counts what a permit publishes whatever the other filters say', async () => {
    const { data } = await find({ facility_ids: [ADVANCED_LOTTERY], query: 'colchuck lake' });
    expect(data.per_facility[0]?.entries_published).toBe(5);
    expect(data.total).toBeLessThan(5);
    expect((await find({ state: 'WA' })).data.per_facility).toEqual([]);
  });

  it('says only why nothing can match when no permit asked about has entries', async () => {
    const { data } = await find({ facility_ids: [DAILY_LOTTERY], query: 'colchuck' });
    expect(data).toMatchObject({ entries: [], total: 0 });
    expect(data.notice).not.toContain('No entry matched');
    expect(data.notice).toMatch(/^RIDB publishes no entries for "Enchantment Permit Area Daily/);
  });

  it('points to the tickets of a permit filed as a ticket desk', async () => {
    const { data } = await find({ facility_ids: ['234640', DAILY_LOTTERY] });
    expect(data.notice).toContain(
      'recreation_find_tours lists the tickets of "MAMMOTH CAVE NATIONAL PARK TOURS" (234640).',
    );
    expect((await find({ facility_ids: [DAILY_LOTTERY] })).data.notice).not.toContain('tickets');
  });

  it('points to history that is there', async () => {
    const { data } = await call(getBookingHistoryTool, { facility_ids: [DAILY_LOTTERY] });
    expect(data.facilities[0]).toMatchObject({ found: true, lottery: { applications: 129 } });
  });

  it.each<[filter: string, input: Input, expected: string[]]>([
    ['state', { state: 'mn' }, ['1', '10', '2']],
    ['state, by name', { state: 'California' }, ['155', '166', '31', '688']],
    ['query, in the entry’s town', { query: 'lone pine' }, ['166']],
    ['query, in the district', { query: 'gunflint' }, ['1', '10']],
    ['query, in the permit’s name', { query: 'Mount Whitney' }, ['155', '166', '688']],
    ['query and state', { query: 'exit', state: 'WA' }, ['30']],
    ['several permits', { facility_ids: ['234652', '251982'] }, ['31', '833']],
    ['one permit and a state', { facility_ids: [BOUNDARY_WATERS], state: 'MN' }, ['1', '10', '2']],
  ])('filters by %s', async (_filter, input, expected) => {
    expect(await sortedIds(input)).toEqual(expected);
  });

  it('leaves out the entry of a facility the export lacks', async () => {
    // Entry 555 belongs to 250848.
    const { data } = await find({ facility_ids: ['250848'] });
    expect(data).toMatchObject({
      entries: [],
      per_facility: [{ facility_id: '250848', found: false, entries_published: 0 }],
    });
    expect(data.notice).toMatch(
      /^RIDB's export has no record of 250848; recreation_get_booking_history still answers for it\./,
    );
    expect(data.notice).not.toContain('No facility has the ID');
    expect(data.notice).not.toContain('No entry matched');
    expect((await find({ query: 'clear creek management' })).data.total).toBe(0);
  });

  it('names the filter to drop, the permit only when nothing else helps', async () => {
    const byState: Input = { facility_ids: [BOUNDARY_WATERS], state: 'WA' };
    expect(await noticeOf(byState)).toContain('No entry matched. Without state, 3 match.');
    expect(await sortedIds({ facility_ids: [BOUNDARY_WATERS] })).toEqual(['1', '10', '2']);

    // Two Boundary Waters entries name a paddle.
    const byPermit: Input = { facility_ids: [ADVANCED_LOTTERY], state: 'MN', query: 'paddle' };
    expect(await noticeOf(byPermit)).toContain('Without facility_ids, 2 match.');
    expect(await sortedIds({ state: 'MN', query: 'paddle' })).toEqual(['1', '10']);
  });

  it('says what each word matches alone, and never to drop the only filter', async () => {
    // Without the query nothing is left to search by, and the call would fail with scope_missing.
    expect(await noticeOf({ query: 'gunflint whitney' })).toContain(
      'No entry matched. Alone, "gunflint" matches 2 entries and "whitney" matches 3.',
    );
  });

  it('walks every page once and says so past the end', async () => {
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data } = await find({ facility_ids: [ADVANCED_LOTTERY], limit: 2, offset });
      seen.push(...data.entries.map(({ entry_id }) => entry_id));
      offset = data.next_offset;
    }
    expect(seen).toEqual(['29', '30', '28', '23', '27']);
    const full = (await find({ facility_ids: [ADVANCED_LOTTERY], limit: 5 })).data;
    expect(full.entries).toHaveLength(5);
    expect(full).not.toHaveProperty('next_offset');
    const past = (await find({ facility_ids: [ADVANCED_LOTTERY], offset: 5 })).data;
    expect(past).toMatchObject({ entries: [], total: 5 });
    expect(past.notice).toContain('Offset 5 is past the end: 5 entries match.');
    expect(await noticeOf({ query: 'JM35', offset: 9 })).toContain('1 entry matches.');
  });

  it.each<[what: string, input: Input, message: string]>([
    ['nothing', {}, 'None of facility_ids, entry_ids, query, and state was given.'],
    [
      'only blanks',
      { facility_ids: ['', ' '], entry_ids: [' '], query: ' ', state: '' },
      'None of facility_ids, entry_ids, query, and state was given.',
    ],
    ['only paging', { limit: 5, include_unlisted: true }, 'None of facility_ids'],
    ['a query of punctuation', { query: '***' }, 'The query holds no letters or digits'],
  ])('fails with scope_missing on %s, and its recovery works', async (_what, input, message) => {
    const failure = await fail(findPermitEntriesTool, input);
    const recovery = recoveryOf(findPermitEntriesTool, 'scope_missing');
    expect(failure.data).toMatchObject({ reason: 'scope_missing', recovery: { hint: recovery } });
    expect(failure.message).toContain(message);
    expect(failure.text).toContain(recovery);
    expect(recovery).toContain('entry_ids');
    for (const scope of [
      { facility_ids: ['233396'] },
      { entry_ids: ['2'] },
      { query: 'trout' },
      { state: 'MN' },
    ]) {
      expect((await find({ ...input, ...scope })).data.total).toBeGreaterThan(0);
    }
  });

  it('leaves out a query of punctuation beside another scope, and says so', async () => {
    const { data } = await find({ state: 'MN', query: '"*' });
    expect(data.total).toBe(3);
    expect(data.notice).toContain('holds no letters or digits');
    expect(data.applied_filters).toEqual({ state: 'MN' });
  });

  it('fails with unknown_state and its recovery', async () => {
    const failure = await fail(findPermitEntriesTool, { state: 'Minesota' });
    const recovery = recoveryOf(findPermitEntriesTool, 'unknown_state');
    expect(failure.data).toMatchObject({ reason: 'unknown_state', recovery: { hint: recovery } });
    expect(failure.message).toContain('Minnesota (MN)');
    expect(failure.text).toContain(recovery);
  });

  it('reads ten IDs', async () => {
    const ten = Array.from({ length: 10 }, (_, i) => `x${i}`);
    const { data, text } = await find({ facility_ids: [...ten, 'x9', ''] });
    expect(data.per_facility.map(({ facility_id }) => facility_id)).toEqual(ten);
    expect(data).not.toHaveProperty('unread_facility_ids');
    expect(text).not.toContain('Unread facility IDs');
    expect(data.notice).not.toContain('were read');
  });

  it('reads the first ten of a longer list, and names the rest for another call', async () => {
    const ten = [...Array.from({ length: 9 }, (_, i) => `x${i}`), ADVANCED_LOTTERY];
    const { data, text } = await find({ facility_ids: [...ten, OLD_WHITNEY] });
    expect(data.total).toBe(5);
    expect(data.per_facility.map(({ facility_id }) => facility_id)).toEqual(ten);
    expect(data.applied_filters).toEqual({ facility_ids: ten });
    expect(data.unread_facility_ids).toEqual([OLD_WHITNEY]);
    expect(data.notice).toContain(
      `The first 10 of 11 facility_ids were read. Pass the other one in another call: ${OLD_WHITNEY}.`,
    );
    expect(text).toContain(`**Unread facility IDs:** ${OLD_WHITNEY}`);
    expect((await find({ facility_ids: [OLD_WHITNEY] })).data.total).toBe(3);
  });

  // Last, since they change the page lists the suite serves.
  describe('page lists', () => {
    it('hide the entries of a permit without a page, and still count them per permit', async () => {
      publishPages(directory.mirrorDir, REAL_PAGES);
      const { data } = await find({ facility_ids: [OLD_WHITNEY, BOUNDARY_WATERS] });
      expect(data).toMatchObject({ total: 3, hidden_unlisted: 3, sitemap_date: '2026-12-22' });
      expect(data.per_facility[0]).toEqual({
        facility_id: OLD_WHITNEY,
        found: true,
        name: '(OLD) Mt. Whitney (OLD)',
        entries_published: 3,
      });
      expect(data.notice).toBe(
        '3 unlisted entries match: "AA08", "JM35", and "YOS5". They have no page today; repeat with include_unlisted: true.',
      );
    });

    it('show them when asked, without a link to a missing page', async () => {
      const { data } = await find({ facility_ids: [OLD_WHITNEY], include_unlisted: true });
      expect(data).toMatchObject({ total: 3, hidden_unlisted: 0 });
      for (const entry of data.entries) expect(entry).not.toHaveProperty('booking_url');
      expect(data.applied_filters).toMatchObject({ include_unlisted: true });
    });

    it('name a hidden entry by ID and return its requested texts on retry', async () => {
      publishPages(directory.mirrorDir, REAL_PAGES);
      const input = { entry_ids: ['166'], facility_ids: [OLD_WHITNEY] };
      const { data } = await find(input);
      expect(data).toMatchObject({
        entries: [],
        hidden_unlisted: 1,
        per_facility: [{ entries_published: 3 }],
      });
      expect(data.notice).toContain('Hidden entry IDs: 166.');
      expect(data.notice).toContain('include_unlisted: true');
      expect(data.notice).not.toContain('No entry matched.');
      const retry = await find({ ...input, include_unlisted: true, sections: ['parking'] });
      expect(retry.data.entries).toMatchObject([{ entry_id: '166', parking: expect.any(String) }]);
      expect(retry.text).not.toContain('**Description**');
    });

    it('take the page away from a permit without entries, and keep its history', async () => {
      publishPages(directory.mirrorDir, { ...REAL_PAGES, '/permit/sitemap1.xml.gz': [] });
      const { data } = await find({ facility_ids: [DAILY_LOTTERY] });
      expect(data.per_facility[0]).not.toHaveProperty('booking_url');
      expect(data.notice).toBe(
        'RIDB publishes no entries for "Enchantment Permit Area Daily Lottery" (445863); use recreation_get_booking_history for demand.',
      );
    });
  });
});

describe('recreation_find_permit_entries over made-up permits', () => {
  const MARKUP = String.raw`North | *Fork* \ [x](https://example.org) <b>`;
  const permit = (FacilityID: string, FacilityName: string) => ({
    FacilityID,
    FacilityName,
    FacilityTypeDescription: 'Permit',
    FacilityLatitude: '0',
    FacilityLongitude: '0',
    Reservable: 'true',
    Enabled: 'true',
  });
  const entry = (PermitEntranceID: string, PermitEntranceName: string) => ({
    PermitEntranceID,
    PermitEntranceName,
    PermitEntranceType: 'Launch | *A*',
    FacilityID: 'river',
    District: 'Line one\nLine two',
    Latitude: '0',
    Longitude: '0',
  });
  const directory = useDirectory({
    Facilities: appendRows([permit('bare', 'Bare Permit'), permit('river', 'Two\nRivers *old*')]),
    PermitEntrances: appendRows([
      entry('markup', MARKUP),
      ...Array.from({ length: 500 }, (_, i) => entry(`e${String(499 - i).padStart(3, '0')}`, 'Zz')),
    ]),
  });

  it('says less when there is less to point to', async () => {
    expect(await noticeOf({ facility_ids: ['bare'] })).toContain(
      'RIDB publishes no entries for "Bare Permit" (bare); use the booking_url in per_facility.',
    );
    publishPages(directory.mirrorDir, {});
    expect(await noticeOf({ facility_ids: ['bare'] })).toBe(
      'RIDB publishes no entries for "Bare Permit" (bare).',
    );
  });

  it('keeps text that looks like Markdown on both surfaces', async () => {
    const { data, text } = await find({
      facility_ids: ['river'],
      include_unlisted: true,
      limit: 1,
    });
    expect(data.entries[0]).toMatchObject({
      name: MARKUP,
      type: 'Launch | *A*',
      district: 'Line one\nLine two',
      facility_name: 'Two\nRivers *old*',
    });
    expect(text).toContain(String.raw`### North \| \*Fork\* \\ \[x\](https://example.org) \<b>`);
    expect(text).toContain(String.raw`**Type:** Launch \| \*A\*`);
    expect(text).toContain('**District:** Line one\\\nLine two');
  });

  it('accounts for both limits without calling an unread entry or permit unknown', async () => {
    const read = Array.from({ length: 500 }, (_, i) => `e${String(i).padStart(3, '0')}`);
    const facility_ids = [...Array.from({ length: 10 }, (_, i) => `x${i}`), 'river'];
    const waiting = await find({ entry_ids: ['e000'], facility_ids });
    expect(waiting.data.notice).toContain(
      'Retry these entry IDs with their unread facilities: e000 (facility river).',
    );
    const entry_ids = [' e000 ', '', ...read, 'markup'];
    const { data, text } = await find({
      entry_ids,
      facility_ids: ['river'],
      include_unlisted: true,
      limit: 1,
    });
    expect(data.total).toBe(500);
    expect(data.per_facility[0]?.entries_published).toBe(501);
    expect(data.applied_filters?.entry_ids).toEqual(read);
    expect(data.unread_entry_ids).toEqual(['markup']);
    expect(data.notice).toContain('The first 500 of 501 entry_ids were read.');
    expect(text).toContain('**Unread entry IDs:** markup');
    expect(await ids({ entry_ids: data.unread_entry_ids, include_unlisted: true })).toEqual([
      'markup',
    ]);
  });

  it('returns 500 at the cap in ID order, and above it says the limit was lowered', async () => {
    const input: Input = { facility_ids: ['river'], include_unlisted: true };
    const atCap = (await find({ ...input, limit: 500 })).data;
    expect(atCap.entries).toHaveLength(500);
    expect(atCap.entries[1]?.entry_id).toBe('e000');
    expect(atCap).toMatchObject({ total: 501, next_offset: 500 });
    expect(atCap).not.toHaveProperty('notice');
    const above = (await find({ ...input, limit: 501 })).data;
    expect(above.entries).toHaveLength(500);
    expect(above.notice).toContain('The limit of 501 was lowered to 500');
  });
});

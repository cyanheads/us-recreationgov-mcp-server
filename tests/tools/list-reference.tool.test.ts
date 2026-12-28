/**
 * @fileoverview Tests for `recreation_list_reference` over the fixture directory:
 * what each topic lists, the filter, paging, and coverage while a directory
 * answers. What it says without one is in `directory-states.test.ts`. Counts were
 * taken from the published CSV rows.
 * @module tests/tools/list-reference.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it, vi } from 'vitest';
import { findCampgroundsTool } from '@/mcp-server/tools/definitions/find-campgrounds.tool.js';
import { findCampsitesTool } from '@/mcp-server/tools/definitions/find-campsites.tool.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { ControlDb } from '@/services/directory/control-db.js';
import { versionDir } from '@/services/directory/current-files.js';
import { appendRows, call, fail, NOW, PAGES, publishPages, useDirectory } from './harness.js';

type Input = z.input<typeof listReferenceTool.input>;

const list = (topic: Input['topic'], input: Omit<Input, 'topic'> = {}) =>
  call(listReferenceTool, { ...input, topic });
const values = async (topic: Input['topic'], input?: Omit<Input, 'topic'>) =>
  (await list(topic, input)).data.entries.map(({ value }) => value);

describe('recreation_list_reference', () => {
  const directory = useDirectory();

  describe('activities', () => {
    it('lists each by ID with its name and how many places have it, in name order', async () => {
      const { data, text } = await list('activities', { limit: 500 });
      expect(data.total).toBe(154);
      expect(data.entries).toHaveLength(154);
      expect(data.entries[0]).toEqual({ value: '100049', label: 'ACCESSIBLE SWIMMING', count: 0 });
      // 8 facilities and 15 areas are tagged with it.
      expect(data.entries).toContainEqual({ value: '9', label: 'CAMPING', count: 23 });
      expect(text).toContain('- **9** · **Name:** CAMPING · **Count:** 23');
      expect(data.data_as_of).toBe('2026-12-21');
    });
  });

  describe('agencies', () => {
    it('lists each by abbreviation with its name and the other spellings accepted', async () => {
      const { data, text } = await list('agencies');
      const byValue = new Map(data.entries.map((entry) => [entry.value, entry]));
      expect(data.entries).toHaveLength(data.total);
      expect(byValue.get('FS')).toEqual({
        value: 'FS',
        label: 'USDA Forest Service',
        aliases: ['USFS'],
        count: 17,
      });
      expect(byValue.get('USACE')).toEqual({
        value: 'USACE',
        label: 'US Army Corps of Engineers',
        aliases: ['ACE', 'COE', 'corps of engineers'],
        count: 4,
      });
      expect(byValue.get('FWS')?.aliases).toEqual(['USFWS']);
      expect(byValue.get('BOR')?.aliases).toEqual(['USBR']);
      expect(byValue.get('DOT')).toEqual({
        value: 'DOT',
        label: 'Department of Transportation',
        count: 0,
      });
      expect(text).toContain('**Also accepted:** ACE, COE, corps of engineers');
      // Letter case doesn't decide the order.
      const order = data.entries.map(({ value }) => value);
      expect(order.indexOf('Presidio')).toBeLessThan(order.indexOf('SI'));
      expect(order.indexOf('Treasury')).toBeLessThan(order.indexOf('TX'));
    });
  });

  describe('attributes', () => {
    it('lists each campsite attribute with how many sites state it', async () => {
      const { data } = await list('attributes');
      expect(data.total).toBe(68);
      const counts = new Map(data.entries.map(({ count, value }) => [value, count]));
      expect(data.entries[0]?.value).toBe('Accessibility');
      expect(counts.get('Accessibility')).toBe(13);
      expect(counts.get('Max Vehicle Length')).toBe(146);
      expect(counts.get('Pets Allowed')).toBe(169);
      expect(counts.get('Sewer Hookup')).toBe(9);
    });

    it('says which filter reads an attribute, and the topic says how to read the rest', async () => {
      const { data, text } = await list('attributes');
      const filters = data.entries.flatMap(({ description, value }) =>
        description === undefined ? [] : [[value, description]],
      );
      expect(Object.fromEntries(filters)).toEqual({
        Accessibility: 'Read by the accessible filter.',
        'Accessible Occupant Message': 'Read by the accessible filter.',
        'Driveway Entry': 'Read by the driveway_entry filter.',
        'Driveway Length': 'Read by the rig filter.',
        'Electricity Hookup': 'Read by the hookups and min_amps filters.',
        'Max Num of People': 'Read by the min_people and party_size filters.',
        'Max Num of Vehicles': 'Read by the rig filter.',
        'Max Vehicle Length': 'Read by the rig filter.',
        'Min Num of People': 'Read by the party_size filter.',
        'Pets Allowed': 'Read by the pets_allowed filter.',
        'Proximity to Water': 'Read by the water_proximity filter.',
        'Sewer Hookup': 'Read by the hookups filter.',
        'Site Access': 'Read by the rig filter.',
        'Site Length': 'Read by the rig filter.',
        'Tent Pad Length': 'Read by the rig filter.',
        'Tent Pad Width': 'Read by the rig filter.',
        'Water Hookup': 'Read by the hookups filter.',
      });
      // Each names an input both campground tools have.
      const named = filters.flatMap(
        ([, meaning = '']) =>
          /^Read by the (.+?) filters?\.$/.exec(meaning)?.[1]?.split(' and ') ?? [],
      );
      expect(named.length).toBeGreaterThanOrEqual(filters.length);
      for (const tool of [findCampgroundsTool, findCampsitesTool]) {
        for (const name of named) expect(Object.keys(tool.input.shape)).toContain(name);
      }
      expect(text).toContain('- **Pets Allowed** · **Meaning:** Read by the pets');
      const { topic } = listReferenceTool.input.shape;
      expect(topic.description).toContain('include: ["attributes"] on recreation_find_campsites');
    });
  });

  describe('the fixed topics', () => {
    it('list the nine facility kinds', async () => {
      const { data } = await list('facility_kinds');
      expect(data.entries.map(({ value }) => value)).toEqual([
        'campground',
        'permit',
        'timed_entry',
        'ticket',
        'day_pass',
        'tree_permit',
        'venue',
        'visitor_center',
        'other',
      ]);
      for (const { description } of data.entries) expect(description).toMatch(/^[A-Z].+\.$/);
      // Nothing here comes from the directory, so nothing dates it.
      expect(data).not.toHaveProperty('data_as_of');
    });

    it('list each site type with the RIDB types behind it and what else the filter takes', async () => {
      const { data } = await list('site_types');
      const byValue = new Map(data.entries.map(({ description, value }) => [value, description]));
      expect([...byValue.keys()]).toEqual([
        'standard',
        'tent_only',
        'rv',
        'group',
        'equestrian',
        'walk_in',
        'boat_in',
        'cabin',
        'yurt',
        'lookout',
        'shelter',
        'mooring',
        'zone',
        'parking',
        'day_use',
        'other',
      ]);
      expect(byValue.get('walk_in')).toMatch(
        /RIDB types: (?:WALK TO, HIKE TO|HIKE TO, WALK TO)\. The filter also matches GROUP (?:WALK|HIKE) TO and GROUP (?:WALK|HIKE) TO\.$/,
      );
      expect(byValue.get('tent_only')).toContain(
        'The filter also matches GROUP TENT ONLY AREA NONELECTRIC.',
      );
      expect(byValue.get('day_use')).toContain('BALL FIELD');
      expect(byValue.get('yurt')).not.toContain('also matches');
      // Held for management, so never returned and never described as if it were.
      expect([...byValue.values()].join(' ')).not.toContain('MANAGEMENT');
    });

    it('list the equipment under RIDB’s own names', async () => {
      const { data, text } = await list('equipment');
      expect(data.entries.map(({ value }) => value)).toEqual([
        'Tent',
        'SMALL TENT',
        'LARGE TENT OVER 9X12`',
        'RV',
        'RV/MOTORHOME',
        'Trailer',
        'FIFTH WHEEL',
        'PICKUP CAMPER',
        'POP UP',
        'CARAVAN/CAMPER VAN',
        'VEHICLE',
        'CAR',
        'Boat',
        'Horse',
        'Hammock',
      ]);
      expect(text).toContain('- **LARGE TENT OVER 9X12\\`** · **Meaning:**');
    });
  });

  describe('filter', () => {
    it('keeps the entries that hold every word, in any case and order', async () => {
      expect(await values('activities', { filter: 'BIKING fat tire' })).toEqual([
        '100095',
        '100108',
      ]);
      expect(await values('activities', { filter: 'skiing' })).toHaveLength(6);
    });

    it.each([
      ['stargazing', ['100015', '100083']],
      ['STAR-GAZING', ['100015', '100083']],
      ['scubadiving', ['100038', '100104']],
      ['E-Biking Class 1', ['100092']],
      ['E-biking 1', ['100092']],
      ['2 EBiking', ['100093']],
      ['Fat Tire Biking 1', ['100095', '100108']],
      ['class 2 e-biking', ['100093']],
      ['EBiking, Class 3', ['100094']],
      ['100093', ['100093']],
      ['100093 biking', ['100093']],
      ['scuba 104', ['100104']],
      ['10010 scuba', ['100104']],
      ['scuba 4', ['100104']],
      ['scuba 100', ['100038', '100104']],
      ['biking 10009', ['100092', '100093', '100094', '100095']],
      ['biking class 4', []],
      ['0 E-Biking Class 1', ['100092']],
      ['E-Biking Class 2 3', ['100093']],
      ['E-Biking 2 Class', ['100093']],
      ['class 10009', ['100092', '100093', '100094']],
    ] as const)('matches activity labels and IDs separately for %s', async (filter, expected) => {
      expect(await values('activities', { filter })).toEqual(expected);
    });

    it('looks in values, names, and other spellings', async () => {
      expect(await values('agencies', { filter: 'usbr' })).toEqual(['BOR']);
      expect(await values('agencies', { filter: 'reclamation' })).toEqual(['BOR']);
      expect(await values('agencies', { filter: 'bor' })).toContain('BOR');
      expect(await values('facility_kinds', { filter: 'visitor center' })).toEqual([
        'visitor_center',
      ]);
      expect(await values('equipment', { filter: 'fifth-wheel' })).toEqual(['FIFTH WHEEL']);
    });

    it('reads the punctuation in a name as a space', async () => {
      expect(await values('activities', { filter: 'historic & cultural' })).toEqual(['8']);
      expect(await values('activities', { filter: 'cabins/overnight' })).toEqual(['30']);
    });

    it('finds a name written with "and" for its "&", as the activity filter does', async () => {
      const spelled = 'historic and cultural site';
      const { data } = await call(findCampgroundsTool, { activity: spelled });
      expect(data.applied_filters?.activity).toBe('HISTORIC & CULTURAL SITE');
      expect(await values('activities', { filter: spelled })).toEqual(['8']);
    });

    it('says how many there are when none matches', async () => {
      const { data } = await list('equipment', { filter: 'submarine' });
      expect(data).toMatchObject({ entries: [], total: 0 });
      expect(data.notice).toBe(
        'No entry of equipment matched "submarine". Without filter, 15 are listed.',
      );
    });

    it('is left out when it is blank, and with a word when it is only punctuation', async () => {
      const blank = (await list('equipment', { filter: '  ' })).data;
      expect(blank.total).toBe(15);
      expect(blank).not.toHaveProperty('notice');
      const punctuation = (await list('equipment', { filter: '- & *' })).data;
      expect(punctuation.total).toBe(15);
      expect(punctuation.notice).toBe('The filter holds no letters or digits, so it was left out.');
    });
  });

  describe('paging', () => {
    it('returns 100 by default and walks the rest', async () => {
      const first = (await list('activities')).data;
      expect(first.entries).toHaveLength(100);
      expect(first).toMatchObject({ total: 154, next_offset: 100 });
      const rest = (await list('activities', { offset: 100 })).data;
      expect(rest.entries).toHaveLength(54);
      expect(rest).not.toHaveProperty('next_offset');
      const seen = [...first.entries, ...rest.entries].map(({ value }) => value);
      expect(new Set(seen).size).toBe(154);
    });

    it('says how many match past the end, one or many', async () => {
      const last = (await list('equipment', { offset: 14 })).data;
      expect(last.entries.map(({ value }) => value)).toEqual(['Hammock']);
      expect(last).not.toHaveProperty('notice');
      const past = (await list('equipment', { offset: 15 })).data;
      expect(past).toMatchObject({ entries: [], total: 15 });
      expect(past).not.toHaveProperty('next_offset');
      expect(past.notice).toBe('Offset 15 is past the end: 15 entries match.');
      const one = (await list('equipment', { filter: 'hammock', offset: 1 })).data;
      expect(one.notice).toBe('Offset 1 is past the end: 1 entry matches.');
    });

    it('lowers a limit above 500, and says so', async () => {
      expect((await list('activities', { limit: 500 })).data).not.toHaveProperty('notice');
      const lowered = 'The limit of 501 was lowered to 500, the most one call returns.';
      expect((await list('activities', { limit: 501 })).data.notice).toBe(lowered);
      expect((await list('coverage', { limit: 501 })).data.notice).toBe(lowered);
    });
  });

  it.each([
    ['an unknown topic', { topic: 'campgrounds' }, 'topic'],
    ['no topic', {}, 'topic'],
    ['a limit of 0', { topic: 'agencies', limit: 0 }, 'limit'],
    ['part of a row', { topic: 'agencies', limit: 1.5 }, 'limit'],
    ['a negative offset', { topic: 'agencies', offset: -1 }, 'offset'],
  ])('refuses %s', async (_what, input, field) => {
    const { code, message } = await fail(listReferenceTool, input);
    expect(code).toBe(-32602);
    expect(message).toContain(field);
  });

  // Last, since they change the build state, the page lists, and the clock.
  describe('coverage', () => {
    const withControl = async (act: (control: ControlDb) => void) => {
      const control = await ControlDb.open(versionDir(directory.mirrorDir));
      act(control);
      control.close();
    };

    it('says that filter doesn’t apply, and lists no entries', async () => {
      const { data, text } = await list('coverage', { filter: 'camp' });
      expect(data).toMatchObject({ entries: [], total: 0 });
      expect(data.coverage?.build_state).toBe('ready');
      expect(data.notice).toBe('filter does not apply to coverage, so it was ignored.');
      expect(text).toContain('- **Build state:** ready');
      expect(text).not.toContain('Shown');
      expect(text).toContain('- **Campgrounds without coordinates:** 1');
    });

    it('reports a refresh with its progress beside the directory that answers', async () => {
      await withControl((control) => {
        control.claimLease('export', 'builder');
        control.recordProgress('export', {
          phase: 'loading',
          bytesDone: 171e6,
          bytesTotal: 171e6,
          startedAt: NOW.getTime() - 40_000,
        });
      });
      const { data, text } = await list('coverage');
      expect(data.coverage).toMatchObject({
        build_state: 'refreshing',
        phase: 'loading',
        bytes_done: 171e6,
        bytes_total: 171e6,
        export_date: '2026-12-21',
        facilities: 22,
      });
      expect(text).toContain('- **Phase:** loading');
      // The other topics keep answering.
      expect((await list('agencies')).data.data_as_of).toBe('2026-12-21');
      await withControl((control) => control.releaseLease('export', 'builder'));
      expect((await list('coverage')).data.coverage?.build_state).toBe('ready');
    });

    it('counts the page lists read, and dates them by the oldest', async () => {
      const before = (await list('coverage')).data;
      expect(before.coverage?.sitemap_types_loaded).toBe(0);
      expect(before.coverage?.sitemap_types_total).toBeUndefined();
      expect(before).not.toHaveProperty('sitemap_date');

      publishPages(directory.mirrorDir, PAGES, {
        readAt: '2026-12-20T23:59:59.000Z',
        unread: ['/tour/sitemap1.xml.gz'],
      });
      const { data, text } = await list('coverage');
      expect(data.coverage).toMatchObject({
        sitemap_date: '2026-12-20',
        sitemap_types_loaded: 3,
        sitemap_types_total: 4,
      });
      expect(data.sitemap_date).toBe('2026-12-20');
      expect(text).toContain('- **Sitemap types total:** 4');
    });

    it('and every topic from the directory say when it is over 7 days old', async () => {
      const stale = 'This directory is 8 days old, so recent changes may be missing.';
      vi.setSystemTime(new Date('2026-12-28T23:59:59Z'));
      for (const topic of ['coverage', 'activities', 'agencies', 'attributes'] as const) {
        expect((await list(topic)).data).not.toHaveProperty('notice');
      }
      vi.setSystemTime(new Date('2026-12-29T00:00:00Z'));
      for (const topic of ['coverage', 'activities', 'agencies', 'attributes'] as const) {
        expect((await list(topic)).data.notice).toBe(stale);
      }
      // A fixed topic doesn't come from the directory, so its age says nothing about it.
      expect((await list('equipment')).data).not.toHaveProperty('notice');
      vi.setSystemTime(NOW);
    });
  });
});

describe('recreation_list_reference with more entries than one call returns', () => {
  useDirectory({
    Activities: appendRows(
      Array.from({ length: 400 }, (_, i) => ({
        ActivityID: `9${String(i).padStart(5, '0')}`,
        ActivityName: `Zz ${i}`,
      })),
    ),
  });

  it('returns 500 at the cap and above it', async () => {
    for (const limit of [500, 501]) {
      const { data } = await list('activities', { limit });
      expect(data.entries).toHaveLength(500);
      expect(data).toMatchObject({ total: 554, next_offset: 500 });
    }
  });
});

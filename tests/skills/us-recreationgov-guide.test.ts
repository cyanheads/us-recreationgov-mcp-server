/**
 * @fileoverview Tests that the published skill speaks of the tools as they are:
 * every tool, field, and value it names in code spans exists in the schemas, and
 * its table of identifiers says where each one really comes from and goes.
 * @module tests/skills/us-recreationgov-guide.test
 */

import { readFileSync } from 'node:fs';
import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { allToolDefinitions } from '@/mcp-server/tools/definitions/index.js';

const NAME = 'us-recreationgov-guide';
const SKILL = readFileSync(new URL(`../../skills/${NAME}/SKILL.md`, import.meta.url), 'utf8');

/** What a tool's published schema holds: each field as a dotted path, and every choice. */
interface Vocabulary {
  fields: Set<string>;
  values: Set<unknown>;
}

function readVocabulary(schema: unknown): Vocabulary {
  const vocabulary: Vocabulary = { fields: new Set(), values: new Set() };
  const visit = (node: unknown, path: readonly string[]): void => {
    if (typeof node !== 'object' || node === null) return;
    const { enum: choices, properties, type, ...rest } = node as Record<string, unknown>;
    if (Array.isArray(choices)) for (const choice of choices) vocabulary.values.add(choice);
    if (type === 'boolean') for (const value of [true, false]) vocabulary.values.add(value);
    for (const [name, child] of Object.entries(properties ?? {})) {
      vocabulary.fields.add([...path, name].join('.'));
      visit(child, [...path, name]);
    }
    // Array items and alternatives sit where the field itself does.
    for (const key of ['items', 'anyOf', 'oneOf', 'allOf']) {
      for (const child of [rest[key]].flat()) visit(child, path);
    }
  };
  visit(schema, []);
  return vocabulary;
}

const TOOLS = new Map(
  allToolDefinitions.map(({ input, name, output }) => [
    name as string,
    {
      input: readVocabulary(z.toJSONSchema(input as z.ZodType, { io: 'input' })),
      output: readVocabulary(z.toJSONSchema(output as z.ZodType, { io: 'output' })),
    },
  ]),
);
function toolNamed(name: string) {
  const tool = TOOLS.get(name);
  if (!tool) throw new Error(`No tool is named ${name}.`);
  return tool;
}
const takersOf = (field: string) =>
  [...TOOLS].filter(([, { input }]) => input.fields.has(field)).map(([name]) => name);
/** Whether a field is there, at any depth. `lead_days.p50` keeps its parent. */
const hasField = ({ fields }: Vocabulary, field: string) =>
  [...fields].some((path) => path === field || path.endsWith(`.${field}`));

const CAMPGROUNDS = 'recreation_find_campgrounds';
const CAMPSITES = 'recreation_find_campsites';
const FACILITIES = 'recreation_find_facilities';
const ENTRIES = 'recreation_find_permit_entries';
const TOURS = 'recreation_find_tours';
const AREAS = 'recreation_find_areas';
const HISTORY = 'recreation_get_booking_history';

/** Where the skill's sentences put each field: the tools it is read from or passed to. */
const FIELDS: Record<string, { input?: string[]; output?: string[] }> = {
  facility_ids: { input: [CAMPSITES, ENTRIES, TOURS, HISTORY] },
  kinds: { input: [FACILITIES] },
  kind: { output: [FACILITIES] },
  area: { output: [CAMPGROUNDS, FACILITIES] },
  facility_id: { output: [CAMPGROUNDS, FACILITIES, TOURS, ENTRIES] },
  campsite_id: { output: [CAMPSITES] },
  campsite_ids: { input: [CAMPSITES] },
  area_id: { output: [AREAS, CAMPGROUNDS, FACILITIES], input: [CAMPGROUNDS, FACILITIES, TOURS] },
  tour_id: { output: [TOURS, HISTORY] },
  by_tour: { input: [HISTORY] },
  tours: { output: [HISTORY] },
  tours_without_details: { output: [TOURS] },
  tour_count: { output: [FACILITIES] },
  nightly_rates: { output: [HISTORY] },
  query: { input: [CAMPSITES] },
  tour_ids: { input: [TOURS] },
  entry_id: { output: [ENTRIES] },
  entry_ids: { input: [ENTRIES] },
  booking_url: { output: [CAMPGROUNDS, CAMPSITES, FACILITIES, ENTRIES, TOURS, HISTORY] },
  fit_basis: { output: [CAMPSITES] },
  driveway_ft: { output: [CAMPSITES] },
  min_people: { input: [CAMPGROUNDS, CAMPSITES] },
  party_size: { input: [CAMPGROUNDS, CAMPSITES] },
  required_min_people: { output: [CAMPSITES] },
  first_applied: { output: [HISTORY] },
  last_applied: { output: [HISTORY] },
  hidden_unlisted: { output: [CAMPGROUNDS, FACILITIES, ENTRIES, TOURS] },
  steps: { output: [TOURS] },
  accessibility_text: { output: [TOURS] },
  important_information: { output: [TOURS] },
  description: { output: [TOURS] },
  permits_issued: { output: [HISTORY] },
  dates_without_applications: { output: [HISTORY] },
  'lead_days.p50': { output: [HISTORY] },
  busiest_booking_dates: { output: [HISTORY] },
  early_access_lotteries: { output: [HISTORY] },
  booking_from: { output: [HISTORY] },
};
/** A value, and the tool whose schema offers it. */
const VALUES: Record<string, string> = {
  campground: FACILITIES,
  permit: FACILITIES,
  ticket: FACILITIES,
  timed_entry: FACILITIES,
  unknown: CAMPSITES,
  yes: CAMPSITES,
};

const [, frontmatter = '', body = ''] = SKILL.split(/^---$/m);
const spans = [...new Set([...body.matchAll(/`([^`]+)`/g)].map(([, span = '']) => span))];

describe('the published skill', () => {
  it('is named as its folder, and introduces the tools by their prefix', () => {
    expect(frontmatter).toMatch(new RegExp(`^name: ${NAME}$`, 'm'));
    expect(frontmatter).toContain('recreation_* tools');
    for (const name of TOOLS.keys()) expect(name).toMatch(/^recreation_/);
  });

  it('names nothing these tests don’t place', () => {
    expect(spans.length).toBeGreaterThan(25);
    const placed = [...TOOLS.keys(), ...Object.keys(FIELDS), ...Object.keys(VALUES)];
    // Fields with their values.
    expect(spans.filter((span) => !placed.includes(span))).toEqual([
      'accessible: false',
      'usage: overnight',
    ]);
  });

  it('checks the surrounding area as well as zones before ruling out a permit', () => {
    const gate = body.split('Before saying a place has no permit')[1]?.split('\n\n')[0];
    expect(gate).toContain('zone');
    expect(gate).toContain('hidden_unlisted');
    expect(gate).toContain('spelling');
    expect(gate).toMatch(/park, forest, or wilderness/);
    const firstStep = body.split('### Hike or river to permit to demand')[1]?.split('\n2.')[0];
    expect(firstStep).toContain('without `kinds`');
    expect(firstStep).toMatch(/park, forest, or wilderness/);
  });

  it('names tools that exist', () => {
    const named = [...SKILL.matchAll(/\brecreation_[a-z_]+\b/g)].map(([name]) => name);
    expect(new Set(named)).toEqual(
      new Set([CAMPGROUNDS, CAMPSITES, FACILITIES, AREAS, TOURS, ENTRIES, HISTORY]),
    );
    for (const name of named) expect([...TOOLS.keys()]).toContain(name);
  });

  it.each(Object.entries(FIELDS))('names %s, which is where it says', (field, places) => {
    expect(spans).toContain(field);
    for (const name of places.input ?? []) {
      expect([name, hasField(toolNamed(name).input, field)]).toEqual([name, true]);
    }
    for (const name of places.output ?? []) {
      expect([name, hasField(toolNamed(name).output, field)]).toEqual([name, true]);
    }
  });

  it('names values the schemas offer', () => {
    for (const [value, name] of Object.entries(VALUES)) {
      expect(spans).toContain(value);
      const { input, output } = toolNamed(name);
      expect([value, input.values.has(value) || output.values.has(value)]).toEqual([value, true]);
    }
    expect(toolNamed(FACILITIES).input.values).toContain('permit');
    const { fields, values } = toolNamed(TOURS).output;
    expect(fields).toContain('tours.accessible');
    expect(values).toContain(false);
    const { input: sites } = toolNamed(CAMPSITES);
    expect(sites.fields).toContain('usage');
    expect(sites.values).toContain('overnight');
    // Ordering a lottery's dates by the fewest applications, as its second workflow asks.
    expect(toolNamed(HISTORY).input.values).toContain('fewest');
  });
});

describe('its table of identifiers', () => {
  /** The cells of each row, by ID. */
  const rows = new Map(
    [...body.matchAll(/^\| `(\w+_id)` \| (.+?) \| (.+?) \|$/gm)].map(
      ([, id = '', from = '', to = '']) => [id, { from, to }],
    ),
  );
  const toolsIn = (cell = '') => [...cell.matchAll(/`(recreation_\w+)`/g)].map(([, name]) => name);

  it('covers the five kinds of record, each from tools that return it', () => {
    expect([...rows.keys()]).toEqual([
      'facility_id',
      'campsite_id',
      'area_id',
      'tour_id',
      'entry_id',
    ]);
    for (const [id, { from }] of rows) {
      const sources = toolsIn(from);
      expect(sources.length).toBeGreaterThan(0);
      for (const name of sources) {
        expect([id, name, hasField(toolNamed(name as string).output, id)]).toEqual([
          id,
          name,
          true,
        ]);
      }
    }
    // `area` on a facility row.
    expect(hasField(toolNamed(FACILITIES).output, 'area.area_id')).toBe(true);
  });

  it('sends area_id to the campground, facility, and tour finders, and only they take it', () => {
    expect(rows.get('area_id')?.to).toBe('the campground, facility, and tour finders');
    expect(takersOf('area_id').sort()).toEqual([CAMPGROUNDS, FACILITIES, TOURS].sort());
  });

  it('sends campsite_id back to the tool that looks sites up, and only it takes them', () => {
    const { to } = rows.get('campsite_id') ?? {};
    expect(to).toContain('`campsite_ids`');
    expect(toolsIn(to)).toEqual([CAMPSITES]);
    expect([takersOf('campsite_id'), takersOf('campsite_ids')]).toEqual([[], [CAMPSITES]]);
  });

  it.each([
    ['tour_id', TOURS],
    ['entry_id', ENTRIES],
  ] as const)('sends %s to its own finder and keeps history under the facility', (id, finder) => {
    const { to } = rows.get(id) ?? {};
    expect(to).toContain(`\`${id}s\``);
    expect(toolsIn(to)).toEqual([finder]);
    expect(to).toContain('`facility_id` for booking history');
    expect([takersOf(id), takersOf(`${id}s`)]).toEqual([[], [finder]]);
  });

  it('sends facility_id to the tools that take a list of them', () => {
    expect(rows.get('facility_id')?.to).toBe('every tool that takes `facility_ids`');
    expect(takersOf('facility_id')).toEqual([]);
    expect(takersOf('facility_ids').sort()).toEqual(
      [CAMPSITES, ENTRIES, TOURS, HISTORY, 'recreation_get_facilities'].sort(),
    );
  });
});

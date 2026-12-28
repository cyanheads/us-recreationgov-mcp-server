/**
 * @fileoverview Tests for `RECREATION_CLAMP_LIMITS=false`: a tool advertises the
 * most rows one call returns and the most IDs it reads, and refuses more, where
 * by default it advertises neither, lowers the limit, and reads the first IDs.
 * @module tests/tools/clamp-limits.test
 */

import { type AnyToolDefinition, z } from '@cyanheads/mcp-ts-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail } from './harness.js';

const TOOLS: [name: string, input: Record<string, unknown>][] = [
  ['recreation_find_facilities', {}],
  ['recreation_find_permit_entries', { facility_ids: ['233273'] }],
  ['recreation_find_tours', {}],
  ['recreation_find_areas', {}],
  ['recreation_get_booking_history', { facility_ids: ['233273'] }],
];

/** Every list of IDs a tool takes, and the most one call reads. */
const ID_LISTS: [name: string, field: string, max: number][] = [
  ['recreation_find_campsites', 'facility_ids', 10],
  ['recreation_find_campsites', 'campsite_ids', 500],
  ['recreation_find_permit_entries', 'facility_ids', 10],
  ['recreation_find_permit_entries', 'entry_ids', 500],
  ['recreation_find_tours', 'facility_ids', 10],
  ['recreation_find_tours', 'tour_ids', 500],
  ['recreation_get_booking_history', 'facility_ids', 10],
  ['recreation_get_facilities', 'facility_ids', 50],
  ['recreation_find_areas', 'area_ids', 50],
];

/** A tool whose schema has not been read yet, so the environment decides it. */
async function load(name: string, clamp: string): Promise<AnyToolDefinition> {
  vi.stubEnv('RECREATION_CLAMP_LIMITS', clamp);
  vi.resetModules();
  const { allToolDefinitions } = await import('@/mcp-server/tools/definitions/index.js');
  const tool = allToolDefinitions.find((definition) => definition.name === name);
  if (!tool) throw new Error(`No tool is named ${name}.`);
  return tool;
}
const advertised = ({ input }: AnyToolDefinition, field = 'limit') =>
  z.toJSONSchema(input, { io: 'input' }).properties?.[field] as Record<string, unknown>;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe.each(TOOLS)('%s', (name, input) => {
  it('with RECREATION_CLAMP_LIMITS=false advertises 500 and refuses 501', async () => {
    const tool = await load(name, 'false');
    expect(advertised(tool)).toMatchObject({
      default: 25,
      minimum: 1,
      maximum: 500,
      description: expect.stringMatching(/to return, 1 to 500\. Default 25\.$/),
    });
    expect(tool.input.safeParse({ ...input, limit: 500 }).success).toBe(true);
    const { code, message } = await fail(tool, { ...input, limit: 501 });
    expect(code).toBe(-32602);
    expect(message).toContain('limit: Too big: expected number to be <=500');
    for (const limit of [2.5, 'ten']) {
      expect((await fail(tool, { ...input, limit })).message).toContain(
        'limit: Must be a whole number.',
      );
    }
  });

  it('by default advertises no maximum, says what happens above it, and takes 501', async () => {
    const tool = await load(name, 'true');
    const limit = advertised(tool);
    expect(limit).toMatchObject({ default: 25, minimum: 1 });
    expect(limit).not.toHaveProperty('maximum');
    expect(limit.description).toContain('a larger value returns at most 500 and says so.');
    expect(tool.input.safeParse({ ...input, limit: 501 }).success).toBe(true);
  });
});

it('a malformed RECREATION_CLAMP_LIMITS is left for setup() to report', async () => {
  // Read while the definitions load, it would fail before the startup banner.
  await expect(load('recreation_find_areas', 'sometimes')).resolves.toBeDefined();
});

describe.each(ID_LISTS)('%s %s', (name, field, max) => {
  const ids = Array.from({ length: max + 1 }, (_, index) => String(index + 1));

  it(`with RECREATION_CLAMP_LIMITS=false advertises ${max} and refuses one more`, async () => {
    const tool = await load(name, 'false');
    const list = advertised(tool, field);
    expect(list).toMatchObject({ type: 'array', maxItems: max });
    expect(list.description).toMatch(new RegExp(`up to ${max} `, 'i'));
    expect(list.description).not.toContain('named, not read');
    // Blanks and repeats are dropped before the count.
    const repeated = [...ids.slice(0, max), ' 1 ', ''];
    expect(tool.input.safeParse({ [field]: repeated }).success).toBe(true);
    const { code, message } = await fail(tool, { [field]: ids });
    expect(code).toBe(-32602);
    expect(message).toContain(`${field}: Too big: expected array to have <=${max} items`);
  });

  it('by default advertises no maximum, says what happens above it, and takes one more', async () => {
    const tool = await load(name, 'true');
    const list = advertised(tool, field);
    expect(list).toMatchObject({ type: 'array' });
    expect(list).not.toHaveProperty('maxItems');
    expect(list.description).toMatch(new RegExp(`up to ${max} `, 'i'));
    expect(list.description).toContain('The rest of a longer list is named, not read.');
    expect(tool.input.safeParse({ [field]: ids }).success).toBe(true);
  });
});

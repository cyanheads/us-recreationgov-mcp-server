/**
 * @fileoverview Tests for `RECREATION_CLAMP_LIMITS=false` on the facility,
 * permit, tour, area, and history tools: each advertises the most one call
 * returns and refuses more, where by default it advertises none and lowers it.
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

/** A tool whose schema has not been read yet, so the environment decides it. */
async function load(name: string, clamp: string): Promise<AnyToolDefinition> {
  vi.stubEnv('RECREATION_CLAMP_LIMITS', clamp);
  vi.resetModules();
  const { allToolDefinitions } = await import('@/mcp-server/tools/definitions/index.js');
  const tool = allToolDefinitions.find((definition) => definition.name === name);
  if (!tool) throw new Error(`No tool is named ${name}.`);
  return tool;
}
const advertised = ({ input }: AnyToolDefinition) =>
  z.toJSONSchema(input, { io: 'input' }).properties?.limit as Record<string, unknown>;

describe.each(TOOLS)('%s', (name, input) => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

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
    expect(message).toContain('limit');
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

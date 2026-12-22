/**
 * @fileoverview Generated and adversarial input for the campground, campsite, and
 * reference tools over the fixture directory: no crash, no server path or stack
 * in an error, and no polluted prototype.
 * @module tests/fuzz/tools.fuzz.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { fuzzTool } from '@cyanheads/mcp-ts-core/testing/fuzz';
import { describe, expect, it } from 'vitest';
import { findCampgroundsTool } from '@/mcp-server/tools/definitions/find-campgrounds.tool.js';
import { findCampsitesTool } from '@/mcp-server/tools/definitions/find-campsites.tool.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { useDirectory } from '../tools/harness.js';

/** The same values as the tools' own `min_amps`: `fuzzTool` can't read one literal with several. */
const min_amps = z
  .union([z.literal(15), z.literal(20), z.literal(30), z.literal(50)])
  .optional()
  .describe('Amps.');

describe('over the fixture directory', () => {
  useDirectory();

  it.each([
    { ...findCampgroundsTool, input: findCampgroundsTool.input.extend({ min_amps }) },
    { ...findCampsitesTool, input: findCampsitesTool.input.extend({ min_amps }) },
    listReferenceTool,
  ])('$name survives whatever it is sent', async (tool) => {
    const report = await fuzzTool(tool, { numRuns: 100, numAdversarial: 60, seed: 20_261_222 });
    expect(report.crashes).toEqual([]);
    expect(report.leaks).toEqual([]);
    expect(report.prototypePollution).toBe(false);
    expect(report.totalRuns).toBeGreaterThanOrEqual(100);
  });
});

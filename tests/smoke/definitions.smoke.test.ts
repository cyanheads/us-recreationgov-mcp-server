/**
 * @fileoverview Smoke check that every registered tool is named and read-only.
 * @module tests/smoke/definitions.smoke.test
 */

import { describe, expect, it } from 'vitest';
import { allToolDefinitions } from '@/mcp-server/tools/definitions/index.js';

describe('tool definitions', () => {
  it('registers read-only recreation_* tools with distinct names', () => {
    const names = allToolDefinitions.map(({ name }) => name);
    expect(names).toContain('recreation_find_campgrounds');
    expect(new Set(names).size).toBe(names.length);
    for (const { annotations, name } of allToolDefinitions) {
      expect(name).toMatch(/^recreation_[a-z_]+$/);
      expect(annotations?.readOnlyHint).toBe(true);
    }
  });
});

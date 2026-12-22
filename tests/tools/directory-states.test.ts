/**
 * @fileoverview Tests for what the tools say while there is no directory: each
 * declared `directory_*` reason raised through each tool, and what
 * `recreation_list_reference` still answers, build progress included.
 * @module tests/tools/directory-states.test
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findCampgroundsTool } from '@/mcp-server/tools/definitions/find-campgrounds.tool.js';
import { findCampsitesTool } from '@/mcp-server/tools/definitions/find-campsites.tool.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { ControlDb } from '@/services/directory/control-db.js';
import { versionDir } from '@/services/directory/current-files.js';
import { closeStore } from '@/services/directory/directory-store.js';
import { tempDir } from '../fixtures/temp-dir.js';
import { call, fail, freezeClock, NOW, openStoreOn, recoveryOf, useDirectory } from './harness.js';

/** A call to each tool that needs the directory. */
const CALLS = [
  { tool: findCampgroundsTool, input: {} },
  { tool: findCampsitesTool, input: { facility_ids: ['10207636'] } },
  { tool: listReferenceTool, input: { topic: 'agencies' } },
] as const;

let mirrorDir: string;
beforeEach(() => {
  freezeClock();
  mirrorDir = tempDir();
});
afterEach(() => {
  closeStore();
  vi.useRealTimers();
});

async function withControl(act: (control: ControlDb) => void): Promise<void> {
  const control = await ControlDb.open(versionDir(mirrorDir));
  act(control);
  control.close();
}
/** A build that has 62 of 171 MB after 10 seconds. */
const startBuild = () =>
  withControl((control) => {
    control.claimLease('export', 'builder');
    control.recordProgress('export', {
      phase: 'downloading',
      bytesDone: 62e6,
      bytesTotal: 171e6,
      startedAt: NOW.getTime() - 10_000,
    });
  });
const failBuild = () =>
  withControl((control) => control.recordFailure('export', 'The export host answered 503.'));

const coverage = async () => (await call(listReferenceTool, { topic: 'coverage' })).data.coverage;

describe.each(CALLS)('$tool.name without a directory', ({ input, tool }) => {
  const failure = async (reason: string) => {
    const result = await fail(tool, input);
    const hint = recoveryOf(tool, reason);
    expect(result.data).toMatchObject({ reason, recovery: { hint } });
    expect(result.text).toContain(hint);
    return result;
  };

  it('reports the first build and its progress', async () => {
    openStoreOn(mirrorDir, { autoBuild: true });
    expect((await failure('directory_not_ready')).message).toContain('is about to begin');
    await startBuild();
    const { data, message } = await failure('directory_not_ready');
    expect(message).toContain('downloading the Recreation.gov directory (62 of 171 MB)');
    // 109 MB left at 6.2 MB a second, and 15 seconds to load.
    expect(data).toMatchObject({
      phase: 'downloading',
      bytes_done: 62e6,
      bytes_total: 171e6,
      retryAfter: 33,
    });
  });

  it('reports a failed build and when the next one starts', async () => {
    await failBuild();
    openStoreOn(mirrorDir, { autoBuild: true });
    const { data, text } = await failure('directory_build_failed');
    expect(data).toMatchObject({ next_attempt_at: '2026-12-22T12:15:00.000Z', retryAfter: 900 });
    expect(text).toContain('The export host answered 503.');
    expect(text).toContain('2026-12-22T12:15:00.000Z');
  });

  it('reports that automatic building is off', async () => {
    openStoreOn(mirrorDir);
    await failure('directory_not_built');
  });

  it('reports a folder that can’t be created', async () => {
    const file = join(mirrorDir, 'file');
    writeFileSync(file, '');
    openStoreOn(join(file, 'mirror'), { autoBuild: true });
    await failure('directory_unwritable');
  });
});

describe('the wait an agent is told to read', () => {
  it('is in the text too', async () => {
    await startBuild();
    openStoreOn(mirrorDir, { autoBuild: true });
    const { text } = await fail(findCampgroundsTool, {});
    expect(text).toMatch(/\b33\b/);
  });
});

describe('recreation_list_reference without a directory', () => {
  it.each(['facility_kinds', 'site_types', 'equipment'] as const)('answers %s', async (topic) => {
    openStoreOn(mirrorDir);
    const { data } = await call(listReferenceTool, { topic });
    expect(data.total).toBe({ facility_kinds: 9, site_types: 16, equipment: 15 }[topic]);
    expect(data).not.toHaveProperty('data_as_of');
  });

  it('reports coverage before, during, and after a failed build', async () => {
    openStoreOn(mirrorDir);
    expect(await coverage()).toEqual({ build_state: 'off', fiscal_year: 2025 });
    closeStore();

    openStoreOn(mirrorDir, { autoBuild: true });
    await startBuild();
    expect(await coverage()).toEqual({
      build_state: 'building',
      fiscal_year: 2025,
      phase: 'downloading',
      bytes_done: 62e6,
      bytes_total: 171e6,
    });

    await withControl((control) => control.releaseLease('export', 'builder'));
    await failBuild();
    expect(await coverage()).toEqual({
      build_state: 'failed',
      fiscal_year: 2025,
      last_error: 'The export host answered 503.',
      next_attempt_at: '2026-12-22T12:15:00.000Z',
    });
  });
});

describe('recreation_list_reference with a directory', () => {
  useDirectory();

  it('reports coverage once ready', async () => {
    const { data } = await call(listReferenceTool, { topic: 'coverage' });
    expect(data.coverage).toEqual({
      build_state: 'ready',
      fiscal_year: 2025,
      export_date: '2026-12-21',
      sitemap_types_loaded: 0,
      facilities: 22,
      campsites: 208,
      areas: 17,
      campgrounds_without_coordinates: 1,
      campgrounds_without_sites: 2,
      facilities_without_state: 1,
      facilities_without_agency: 2,
      entries_without_facility: 1,
    });
    expect(data.data_as_of).toBe('2026-12-21');
  });
});

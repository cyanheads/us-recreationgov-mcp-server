/**
 * @fileoverview Tests for the four declared `directory_*` reasons on the
 * facility, permit, tour, area, and history tools, with the recovery on both
 * surfaces. `directory-states.test.ts` covers the campground, campsite, and
 * reference tools, and what still answers without a directory.
 * @module tests/tools/directory-errors.test
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findAreasTool } from '@/mcp-server/tools/definitions/find-areas.tool.js';
import { findFacilitiesTool } from '@/mcp-server/tools/definitions/find-facilities.tool.js';
import { findPermitEntriesTool } from '@/mcp-server/tools/definitions/find-permit-entries.tool.js';
import { findToursTool } from '@/mcp-server/tools/definitions/find-tours.tool.js';
import { getBookingHistoryTool } from '@/mcp-server/tools/definitions/get-booking-history.tool.js';
import { getFacilitiesTool } from '@/mcp-server/tools/definitions/get-facilities.tool.js';
import { ControlDb } from '@/services/directory/control-db.js';
import { versionDir } from '@/services/directory/current-files.js';
import { closeStore } from '@/services/directory/directory-store.js';
import { buildFixtureDirectory } from '../fixtures/export-fixture.js';
import { tempDir } from '../fixtures/temp-dir.js';
import { call, fail, freezeClock, NOW, openStoreOn } from './harness.js';

const MCCOY_CREEK = '239049';

const CALLS = [
  { tool: findFacilitiesTool, input: { kinds: ['permit'] } },
  { tool: getFacilitiesTool, input: { facility_ids: [MCCOY_CREEK] } },
  { tool: findPermitEntriesTool, input: { state: 'MN' } },
  { tool: findToursTool, input: { state: 'KY' } },
  { tool: findAreasTool, input: { state: 'UT' } },
  // The packaged history has no row for it, so only the directory can tell whether it exists.
  { tool: getBookingHistoryTool, input: { facility_ids: [MCCOY_CREEK] } },
] as const;

/** A folder that holds a directory. */
let builtDir: string;
beforeAll(async () => {
  builtDir = tempDir();
  await buildFixtureDirectory(builtDir);
});

/** A folder without one, new for each test. */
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

/** What the design tells an agent to do next, word for word. */
const RECOVERIES = {
  directory_not_ready:
    'The directory is being built for the first time. Wait the seconds given in retryAfter, then repeat this same call.',
  directory_build_failed:
    'The next build attempt starts at the time given in this error. Repeat the call after it; if it keeps failing, the operator should read the server log.',
  directory_not_built:
    'The operator must run us-recreationgov-build, or set RECREATION_AUTO_BUILD=true and restart the server.',
  directory_unwritable:
    'The operator must set RECREATION_MIRROR_DIR to a writable folder and restart the server.',
};

describe.each(CALLS)('$tool.name without a directory', ({ input, tool }) => {
  const failure = async (reason: keyof typeof RECOVERIES) => {
    const result = await fail(tool, input);
    const hint = RECOVERIES[reason];
    expect(result.data).toMatchObject({ reason, recovery: { hint } });
    expect(result.text).toContain(hint);
    return result;
  };

  it('fails with directory_not_ready, and the wait it tells of is on both surfaces', async () => {
    // 40 of 90 MB after 20 seconds: 25 seconds for the rest, and 15 to load.
    await withControl((control) => {
      control.claimLease('export', 'builder');
      control.recordProgress('export', {
        phase: 'downloading',
        bytesDone: 40e6,
        bytesTotal: 90e6,
        startedAt: NOW.getTime() - 20_000,
      });
    });
    openStoreOn(mirrorDir, { autoBuild: true });
    const { data, message, text } = await failure('directory_not_ready');
    expect(data).toMatchObject({ phase: 'downloading', retryable: true, retryAfter: 40 });
    expect(message).toContain('(40 of 90 MB)');
    expect(text).toMatch(/\b40 seconds\b|retryAfter\D+40\b/);
  });

  it('fails with directory_build_failed, and the time it tells of is on both surfaces', async () => {
    await withControl((control) => control.recordFailure('export', 'The disk is full.'));
    openStoreOn(mirrorDir, { autoBuild: true });
    const { data, text } = await failure('directory_build_failed');
    expect(data).toMatchObject({
      next_attempt_at: '2026-12-22T12:15:00.000Z',
      retryable: true,
      retryAfter: 900,
    });
    expect(text).toContain('The disk is full.');
    expect(text).toContain('2026-12-22T12:15:00.000Z');
  });

  it('fails with directory_not_built while automatic building is off', async () => {
    openStoreOn(mirrorDir);
    const { data } = await failure('directory_not_built');
    expect(data.retryable ?? false).toBe(false);
  });

  it('fails with directory_unwritable when the folder can’t be created', async () => {
    const file = join(mirrorDir, 'file');
    writeFileSync(file, '');
    openStoreOn(join(file, 'mirror'), { autoBuild: true });
    const { data } = await failure('directory_unwritable');
    expect(data.retryable ?? false).toBe(false);
  });

  it('answers the same call once a directory is there', async () => {
    openStoreOn(mirrorDir);
    await failure('directory_not_built');
    closeStore();
    openStoreOn(builtDir);
    const { data } = await call(tool, input as never);
    expect(data).toMatchObject({ data_as_of: '2026-12-21' });
  });
});

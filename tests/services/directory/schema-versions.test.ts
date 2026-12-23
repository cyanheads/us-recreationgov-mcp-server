/**
 * @fileoverview Tests for two installed versions of the server that share one
 * cache folder. The other version is the same code under a higher
 * `SCHEMA_VERSION`, loaded a second time; both build and read for real.
 * @module tests/services/directory/schema-versions.test
 */

import { readdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as thisStore from '@/services/directory/directory-store.js';
import { SCHEMA_VERSION } from '@/services/directory/schema.js';
import { BuildBench, DAY, START } from '../../fixtures/build-bench.js';

const OTHER_VERSION = SCHEMA_VERSION + 1;

// Loaded here rather than in a hook, because the fixtures register clean-up of their own.
vi.doMock('@/services/directory/schema.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/directory/schema.js')>()),
  SCHEMA_VERSION: OTHER_VERSION,
}));
vi.resetModules();
const { BuildBench: OtherBench } = await import('../../fixtures/build-bench.js');
const otherStore = await import('@/services/directory/directory-store.js');
vi.doUnmock('@/services/directory/schema.js');

const signal = new AbortController().signal;

/** A bench for each version, on one cache folder. */
async function openBoth() {
  const mine = await BuildBench.open();
  const other = await OtherBench.open({ mirrorDir: mine.mirrorDir });
  for (const [store, bench] of [
    [thisStore, mine],
    [otherStore, other],
  ] as const) {
    store.openStore({
      autoBuild: true,
      log: bench.log,
      mirrorDir: bench.mirrorDir,
      now: () => bench.now,
    });
  }
  return { mine, other };
}

/** What a request to one version's server finds: how many facilities, or why there are none. */
async function ask(store: typeof thisStore): Promise<number | string | undefined> {
  try {
    using directory = await store.getDirectory(signal);
    return directory.handle.prepare<{ n: number }>('SELECT count(*) AS n FROM facility').get()?.n;
  } catch (error) {
    return (error as { data: { reason: string } }).data.reason;
  }
}

afterEach(() => {
  thisStore.closeStore();
  otherStore.closeStore();
});

describe('two versions with one cache folder', () => {
  it('build at the same time, each its own directory', async () => {
    const { mine, other } = await openBoth();
    mine.publish('"mine"', { Facilities: 11 });
    other.publish('"other"', { Facilities: 12 });
    const [first, second] = await Promise.all([mine.build(), other.build()]);
    expect([first.outcome, second.outcome]).toEqual(['published', 'published']);
    expect(first.generation.schemaVersion).toBe(SCHEMA_VERSION);
    expect(second.generation.schemaVersion).toBe(OTHER_VERSION);

    expect(readdirSync(mine.mirrorDir).sort()).toEqual([`v${SCHEMA_VERSION}`, `v${OTHER_VERSION}`]);
    expect(mine.files()).toEqual(['current.json', 'directory-mine.db']);
    expect(other.files()).toEqual(['current.json', 'directory-other.db']);
    expect(await Promise.all([ask(thisStore), ask(otherStore)])).toEqual([11, 12]);
  });

  it('leave each other’s directory alone as each refreshes its own', async () => {
    const { mine, other } = await openBoth();
    await Promise.all([mine.build(), other.build()]);
    for (const day of [1, 2]) {
      mine.now = START + day * DAY;
      mine.publish(`"day-${day}"`, { Facilities: 10 + day });
      expect((await mine.build()).outcome).toBe('published');
      expect(await Promise.all([ask(thisStore), ask(otherStore)])).toEqual([10 + day, 10]);
    }
    expect(other.files()).toEqual(['current.json', 'directory-0f1e2d3c.db']);
    expect(other.control.job('export')).toEqual({ failures: 0, lastSuccessAt: START });
  });

  it('don’t take the other’s directory for their own', async () => {
    const { mine, other } = await openBoth();
    await mine.build();
    expect(await Promise.all([ask(thisStore), ask(otherStore)])).toEqual([
      10,
      'directory_not_ready',
    ]);
    expect((await other.build()).outcome).toBe('published'); // the same export, not "unchanged"
    expect(await ask(otherStore)).toBe(10);
  });
});

describe('a version whose folder another one deleted after 30 days', () => {
  it('goes on with the file it has open, or says that it is being built', async () => {
    const { mine, other } = await openBoth();
    await mine.build();
    expect(await ask(thisStore)).toBe(10);
    // The folder's age is read from the file system, which keeps the real time.
    const published = new Date(START);
    utimesSync(join(mine.dir, 'current.json'), published, published);
    other.now = START + 31 * DAY;
    await other.build();
    expect(readdirSync(mine.mirrorDir)).toEqual([`v${OTHER_VERSION}`]);

    // macOS's SQLite, which Bun uses there, refuses a file that was deleted while it was open.
    const isRefused = process.platform === 'darwin' && process.versions.bun !== undefined;
    expect(await ask(thisStore)).toBe(isRefused ? 'directory_not_ready' : 10);
    expect(await ask(otherStore)).toBe(10);
  });
});

/**
 * @fileoverview Tests for the work of `us-recreationgov-build`, called as the
 * script calls it, with a host on 127.0.0.1 in place of Recreation.gov: what
 * each argument does, the exit codes, and what the person running it is told.
 * The folder, the databases, and the requests are real.
 * @module tests/cli/run-build.test
 */

import { cpSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuildSources } from '@/cli/_run-build.js';
import { ControlDb, type JobName } from '@/services/directory/control-db.js';
import { readCurrent, readListed, versionDir } from '@/services/directory/current-files.js';
import { MINIMUM_ROWS } from '@/services/directory/directory-builder.js';
import { EXPORT_ETAG } from '../fixtures/export-host.js';
import { tempDir } from '../fixtures/temp-dir.js';
import { DOWNLOADS, INDEX, LoopbackHost, PAGE_LISTS } from './loopback-host.js';

const LEVELS = ['debug', 'info', 'notice', 'warning', 'error'] as const;

interface LogLine {
  level: (typeof LEVELS)[number];
  message: string;
}

let host: LoopbackHost;
let mirrorDir: string;
let logged: LogLine[];
let printed: { stderr: string; stdout: string };
/** Called for each line logged. */
let onLog: (line: LogLine) => void;

beforeEach(async () => {
  host = await LoopbackHost.start();
  mirrorDir = join(tempDir(), 'mirror');
  logged = [];
  printed = { stderr: '', stdout: '' };
  onLog = () => {};
  // The real logger starts two threads per run; `build-process.test.ts` covers what it writes.
  vi.spyOn(logger, 'initialize').mockResolvedValue();
  vi.spyOn(logger, 'close').mockResolvedValue();
  for (const level of LEVELS) {
    vi.spyOn(logger, level).mockImplementation((message: string) => {
      logged.push({ level, message });
      onLog({ level, message });
    });
  }
  for (const stream of ['stderr', 'stdout'] as const) {
    vi.spyOn(process[stream], 'write').mockImplementation((text) => {
      printed[stream] += String(text);
      return true;
    });
  }
  // On Bun a build asks for a full garbage collection before each member, most of a small build's time.
  const { Bun } = globalThis as { Bun?: { gc: (force: boolean) => void } };
  if (Bun) vi.spyOn(Bun, 'gc').mockImplementation(() => {});
  // A run lets go of its channel to the parent, which here is the test runner's own.
  if (process.channel?.unref) vi.spyOn(process.channel, 'unref').mockImplementation(() => {});
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await host.stop();
});

const INTERRUPTIONS = ['SIGINT', 'SIGTERM', 'disconnect'] as const;
type Interruption = (typeof INTERRUPTIONS)[number];

interface Run {
  done: Promise<number>;
  /** Calls what this run listens to the event with, and nobody else's listeners. */
  interrupt: (event: Interruption) => void;
}

/** Starts the command in a process of its own as far as its settings go: they are read once each. */
async function start(args: string[], sources: Partial<BuildSources> = host.sources): Promise<Run> {
  vi.resetModules();
  vi.stubEnv('RECREATION_MIRROR_DIR', mirrorDir);
  const { runBuild } = await import('@/cli/_run-build.js');
  const listeners = (event: Interruption) => process.listeners(event as 'disconnect');
  const before = new Map(INTERRUPTIONS.map((event) => [event, listeners(event)]));
  const added = (event: Interruption) =>
    listeners(event).filter((listener) => !before.get(event)?.includes(listener));
  const done = runBuild(args, sources).finally(() => {
    for (const event of INTERRUPTIONS) {
      for (const listener of added(event)) process.off(event, listener);
    }
  });
  return {
    done,
    interrupt: (event) => {
      const [listener, ...others] = added(event);
      if (!listener || others.length > 0) throw new Error(`Not one listener for ${event}.`);
      listener();
    },
  };
}
const run = async (args: string[] = [], sources?: Partial<BuildSources>) =>
  await (await start(args, sources)).done;

/** Resolves at the first line logged that matches. */
const lineLogged = (pattern: RegExp) =>
  new Promise<void>((resolve) => {
    onLog = ({ message }) => {
      if (pattern.test(message)) resolve();
    };
  });
const messages = () => logged.map(({ message }) => message);
const current = () => readCurrent(versionDir(mirrorDir));

/** Reads `control.db` as another process does. */
async function control<T>(read: (db: ControlDb) => T): Promise<T> {
  const db = await ControlDb.open(versionDir(mirrorDir));
  try {
    return read(db);
  } finally {
    db.close();
  }
}
const lease = (job: JobName) => control((db) => db.leaseExpiry(job));

describe('the command line', () => {
  it('--help explains the command and does nothing', async () => {
    expect(await run(['--help'])).toBe(0);
    expect(printed.stderr).toBe('');
    expect(printed.stdout).toMatch(/^Usage: us-recreationgov-build \[--accept-shrink\]\n/);
    expect(printed.stdout).toMatch(/^ {2}--accept-shrink {2,}\S/m);
    expect(printed.stdout).toMatch(/^ {2}--help {2,}\S/m);
    expect(printed.stdout).toContain('RECREATION_MIRROR_DIR');
    expect(host.requests).toEqual([]);
    expect(existsSync(mirrorDir)).toBe(false);
  });

  it('--help doesn’t offer what only the server uses', async () => {
    await run(['--help']);
    expect(printed.stdout).not.toContain('scheduled');
  });

  it('--help wins over the rest of the line', async () => {
    expect(await run(['--accept-shrink', '--help', '--scheduled', 'export'])).toBe(0);
    expect(host.requests).toEqual([]);
  });

  it.each([
    ['an unknown flag', ['--acept-shrink'], '--acept-shrink'],
    ['an unknown short flag', ['-h'], '-h'],
    ['a word', ['export'], 'export'],
    ['a value for a switch', ['--accept-shrink=yes'], '--accept-shrink'],
    ['an unknown job', ['--scheduled', 'photos'], 'photos'],
    ['no job', ['--scheduled'], '--scheduled'],
  ])('%s ends with 2, names it, and shows the usage', async (_case, args, named) => {
    expect(await run(args)).toBe(2);
    expect(printed.stdout).toBe('');
    const [problem = ''] = printed.stderr.split('\n');
    expect(problem).toContain(named);
    expect(printed.stderr).toContain('\nUsage: us-recreationgov-build ');
    expect(host.requests).toEqual([]);
    expect(existsSync(mirrorDir)).toBe(false);
  });
});

describe('an operator’s run', () => {
  it('publishes the export, then reads the page lists', async () => {
    expect(await run()).toBe(0);
    expect(await current()).toMatchObject({
      etag: EXPORT_ETAG,
      exportDate: '2026-12-21',
      counts: { facilities: 10, campsites: 10 },
    });
    const listed = await readListed(versionDir(mirrorDir));
    expect(Object.values(listed?.files ?? {}).flatMap(({ paths }) => paths)).toEqual([
      '/camping/campgrounds/f0',
      '/permits/f1',
    ]);
    expect(host.requests).toEqual([
      'HEAD',
      ...Array.from({ length: DOWNLOADS }, (_, index) => `download ${index}`),
      INDEX,
      ...PAGE_LISTS,
    ]);
    expect(messages()).toEqual([
      `Downloading 0 MB of the Recreation.gov export of 2026-12-21 into ${versionDir(mirrorDir)}.`,
      'The directory now holds the export of 2026-12-21: 10 facilities and 10 campsites.',
      'Reading the list of pages, which takes about four minutes.',
      'Read 2 page lists; 0 were already current.',
    ]);
    expect(await lease('export')).toBeUndefined();
    expect(await lease('sitemaps')).toBeUndefined();
  });

  it('downloads nothing the second time, and says so', async () => {
    await run();
    const before = host.requests.length;
    logged = [];
    expect(await run()).toBe(0);
    expect(host.requests.slice(before)).toEqual(['HEAD', INDEX]);
    expect(messages()).toEqual([
      'The export of 2026-12-21 is still the latest.',
      'Reading the list of pages, which takes about four minutes.',
      'Read 0 page lists; 2 were already current.',
    ]);
  });

  it('works while automatic builds are off, which is when an operator needs it', async () => {
    vi.stubEnv('RECREATION_AUTO_BUILD', 'false');
    expect(await run()).toBe(0);
    expect(await current()).toBeDefined();
  });

  it('fails with 1 when a page list can’t be read, and keeps the directory and the other list', async () => {
    host.refuse(PAGE_LISTS[0], 403);
    expect(await run()).toBe(1);
    expect(logged.at(-1)).toEqual({
      level: 'error',
      message: expect.stringMatching(/^1 of 2 sitemap files could not be read\. .*403/),
    });
    expect(await current()).toBeDefined();
    expect(Object.keys((await readListed(versionDir(mirrorDir)))?.files ?? {})).toEqual([
      PAGE_LISTS[1],
    ]);
  });

  it('fails with 1 when the host refuses, naming the host and its answer', async () => {
    host.refuse('HEAD', 403);
    expect(await run()).toBe(1);
    const { host: address } = new URL(host.sources.siteUrl);
    expect(logged.at(-1)).toEqual({
      level: 'error',
      message: expect.stringMatching(new RegExp(`^${address} answered 403 for /`)),
    });
    expect(await current()).toBeUndefined();
    expect(await lease('export')).toBeUndefined();
  });

  it('waits for a build that is already running instead of starting another', async () => {
    const other = await ControlDb.open(versionDir(mirrorDir));
    try {
      other.claimLease('export', 'another process');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const waiting = lineLogged(/Waiting/);
      const { done } = await start([]);
      await waiting;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(messages()).toEqual([
        'Another process is running the export job. Waiting for it to finish.',
      ]);
      expect(host.requests).toEqual([]);
      other.releaseLease('export', 'another process');
      await vi.advanceTimersByTimeAsync(1_000);
      vi.useRealTimers(); // the run goes on to pause between page lists
      expect(await done).toBe(0);
      expect(host.downloads).toBe(DOWNLOADS);
    } finally {
      other.close();
    }
  });
});

/** Runs over a copy of a folder that an earlier build left, so that tests can share it. */
const continueFrom = (folder: string) => cpSync(folder, mirrorDir, { recursive: true });

describe('a first export below the minimums', () => {
  const rejectedDir = tempDir();

  beforeAll(async () => {
    const earlier = await LoopbackHost.start();
    await expect(earlier.build(rejectedDir, MINIMUM_ROWS)).rejects.toThrow('rows of Facilities');
    await earlier.stop();
  });

  /** The small export with the real minimums, which it is far below. */
  const withMinimums = () => ({ ...host.sources, minimumRows: MINIMUM_ROWS });

  it('is refused with 1, giving both row counts', async () => {
    expect(await run([], withMinimums())).toBe(1);
    expect(logged.at(-1)).toEqual({
      level: 'error',
      message: expect.stringMatching(/^The export holds 10 rows of Facilities, .*10000/),
    });
    expect(await current()).toBeUndefined();
    expect(host.requests).not.toContain(INDEX);
  });

  it('is refused with the flag that accepts it', async () => {
    continueFrom(rejectedDir);
    await run([], withMinimums());
    expect(logged.at(-1)?.message).toContain('--accept-shrink');
  });

  it('is published with --accept-shrink, even after it was refused', async () => {
    continueFrom(rejectedDir);
    expect(await run(['--accept-shrink'], withMinimums())).toBe(0);
    expect(await current()).toMatchObject({ etag: EXPORT_ETAG, counts: { facilities: 10 } });
  });
});

describe('an export much smaller than the current one', () => {
  const DAY_2 = '"day-2"';
  const FEWER = { Facilities: 7 };
  const finishedDir = tempDir();
  const rejectedDir = tempDir();

  beforeAll(async () => {
    const earlier = await LoopbackHost.start();
    await earlier.build(finishedDir);
    cpSync(finishedDir, rejectedDir, { recursive: true });
    earlier.publish(DAY_2, FEWER);
    await expect(earlier.build(rejectedDir)).rejects.toThrow('down from 10');
    await earlier.stop();
  });

  const refusal =
    'The export holds 7 rows of Facilities, down from 10. If that is right, run us-recreationgov-build --accept-shrink.';

  it('is refused with 1 and the flag that accepts it, and the current one stays', async () => {
    continueFrom(finishedDir);
    host.publish(DAY_2, FEWER);
    expect(await run()).toBe(1);
    expect(logged.at(-1)).toEqual({ level: 'error', message: refusal });
    expect(await current()).toMatchObject({ etag: EXPORT_ETAG, counts: { facilities: 10 } });
  });

  it('is refused again without a download, for the same reason', async () => {
    continueFrom(rejectedDir);
    host.publish(DAY_2, FEWER);
    expect(await run()).toBe(1);
    expect(host.requests).toEqual(['HEAD']);
    expect(logged.at(-1)?.message).toContain(refusal);
  });

  it('is published with --accept-shrink', async () => {
    continueFrom(rejectedDir);
    host.publish(DAY_2, FEWER);
    expect(await run(['--accept-shrink'])).toBe(0);
    expect(await current()).toMatchObject({ etag: DAY_2, counts: { facilities: 7 } });
  });
});

describe('a run the server starts', () => {
  it('does the one job it names', async () => {
    expect(await run(['--scheduled', 'sitemaps'])).toBe(0);
    expect(host.requests).toEqual([INDEX, ...PAGE_LISTS]);
    expect(await run(['--scheduled', 'export'])).toBe(0);
    expect(host.requests.slice(3)[0]).toBe('HEAD');
    expect(host.requests).toHaveLength(3 + 1 + DOWNLOADS);
    expect(messages()).not.toContain('Reading the list of pages, which takes about four minutes.');
  });

  it.each(['export', 'sitemaps'] as const)('leaves a running %s job alone', async (job) => {
    const other = await ControlDb.open(versionDir(mirrorDir));
    try {
      other.claimLease(job, 'another process');
      expect(await run(['--scheduled', job])).toBe(0);
      expect(host.requests).toEqual([]);
      expect(logged).toEqual([]);
      expect(other.job(job)).toEqual({ failures: 0 });
      expect(other.leaseExpiry(job)).toBeDefined();
    } finally {
      other.close();
    }
  });

  it('reports a failure as an error once, and as a warning when it repeats', async () => {
    host.refuse('HEAD', 403);
    expect(await run(['--scheduled', 'export'])).toBe(1);
    expect(await run(['--scheduled', 'export'])).toBe(1);
    expect(logged.map(({ level }) => level)).toEqual(['error', 'warning']);
    expect(await control((db) => db.job('export'))).toMatchObject({
      failures: 2,
      lastError: expect.stringContaining('answered 403'),
    });
  });

  it('reports a failure as a warning while a directory is serving', async () => {
    await run(['--scheduled', 'export']);
    host.refuse('HEAD', 403);
    expect(await run(['--scheduled', 'export'])).toBe(1);
    expect(logged.at(-1)?.level).toBe('warning');
  });
});

describe('stopping a run', () => {
  it.each([
    ['SIGINT', 130, 'SIGINT'],
    ['SIGTERM', 143, 'SIGTERM'],
    ['disconnect', 143, 'the end of the server'],
  ] as const)('with %s ends it with %i and no trace of a failure', async (event, code, reason) => {
    const held = host.hold('download 5');
    const { done, interrupt } = await start([]);
    await held.reached;
    const dir = versionDir(mirrorDir);
    expect(readdirSync(dir).filter((name) => name.includes('.partial-'))).not.toEqual([]);
    interrupt(event);
    expect(await done).toBe(code);
    expect(logged.at(-1)).toEqual({ level: 'notice', message: `Stopped by ${reason}.` });
    expect(readdirSync(dir).filter((name) => !name.startsWith('control.db'))).toEqual([]);
    expect(await control((db) => db.job('export'))).toEqual({ failures: 0 });
    expect(await lease('export')).toBeUndefined();
    expect(host.requests).not.toContain(INDEX);
  });

  it('works while it waits for another build', async () => {
    const other = await ControlDb.open(versionDir(mirrorDir));
    try {
      other.claimLease('export', 'another process');
      const waiting = lineLogged(/Waiting/);
      const { done, interrupt } = await start([]);
      await waiting;
      interrupt('SIGINT');
      expect(await done).toBe(130);
      expect(other.leaseExpiry('export')).toBeDefined();
    } finally {
      other.close();
    }
  });

  it('keeps the page lists read so far', async () => {
    const held = host.hold(PAGE_LISTS[1]);
    const { done, interrupt } = await start(['--scheduled', 'sitemaps']);
    await held.reached;
    interrupt('SIGTERM');
    expect(await done).toBe(143);
    const listed = await readListed(versionDir(mirrorDir));
    expect(listed?.expected).toEqual(PAGE_LISTS);
    expect(Object.keys(listed?.files ?? {})).toEqual([PAGE_LISTS[0]]);
    expect(await lease('sitemaps')).toBeUndefined();
  });
});

describe('a run that can’t start', () => {
  it('names the folder it can’t write to and the variable that moves it', async () => {
    const file = join(tempDir(), 'a file');
    writeFileSync(file, '');
    mirrorDir = join(file, 'mirror');
    expect(await run()).toBe(1);
    expect(logged).toEqual([
      { level: 'error', message: expect.stringContaining(`can't be written to ${mirrorDir}.`) },
    ]);
    expect(logged[0]?.message).toContain('Set RECREATION_MIRROR_DIR to a writable folder.');
    expect(host.requests).toEqual([]);
  });

  it('names the setting it can’t read', async () => {
    vi.stubEnv('RECREATION_AUTO_BUILD', 'perhaps');
    expect(await run()).toBe(1);
    expect(printed.stderr).toContain('RECREATION_AUTO_BUILD');
    expect(host.requests).toEqual([]);
    expect(existsSync(mirrorDir)).toBe(false);
  });
});

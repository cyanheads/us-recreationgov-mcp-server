/**
 * @fileoverview Tests for builds as real processes: one that is stopped, one
 * that is killed and replaced, two that want the same folder, one whose disk
 * fills, and the shipped script itself. Starting a process is slow on a busy
 * machine, so hooks do that, each for one step of the story, and the tests look
 * at what came of it.
 * @module tests/cli/build-process.test
 */

import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BuildProgress, ControlDb, type JobRecord } from '@/services/directory/control-db.js';
import { versionDir } from '@/services/directory/current-files.js';
import { findGeneration } from '@/services/directory/generation.js';
import { EXPORT_ETAG } from '../fixtures/export-host.js';
import { tempDir } from '../fixtures/temp-dir.js';
import { DOWNLOADS, INDEX, LoopbackHost, PAGE_LISTS } from './loopback-host.js';
import { type Exit, Processes, type Started } from './processes.js';

/** `EXPORT_ETAG` begins `"0f1e2d3c`. */
const FIRST_FILE = 'directory-0f1e2d3c.db';
const SCHEDULED_EXPORT = ['--scheduled', 'export'];
/** How long the design lets a killed build's lease block the next one. */
const LEASE_MS = 120_000;
const SUCCESS: Exit = { code: 0, signal: null };

/** What a mirror folder holds and what `control.db` says about the export. */
interface Folder {
  files: string[];
  job: JobRecord;
  leaseExpiry: number | undefined;
  progress: BuildProgress | undefined;
}

async function look(mirrorDir: string, clockAheadMs = 0): Promise<Folder> {
  const job = 'export';
  const dir = versionDir(mirrorDir);
  const files = readdirSync(dir).filter((name) => !name.startsWith('control.db'));
  const control = await ControlDb.open(dir, () => Date.now() + clockAheadMs);
  try {
    return {
      files: files.sort(),
      job: control.job(job),
      leaseExpiry: control.leaseExpiry(job),
      progress: control.progress(job),
    };
  } finally {
    control.close();
  }
}

/** The generation a server would open now. */
const serving = (mirrorDir: string) => findGeneration(versionDir(mirrorDir));

/** A host, a folder, and the processes of one `describe`, all gone at its end. */
function useProcesses() {
  const setup = {} as { host: LoopbackHost; mirrorDir: string; processes: Processes };
  beforeAll(async () => {
    setup.mirrorDir = tempDir();
    [setup.host, setup.processes] = await Promise.all([LoopbackHost.start(), Processes.open()]);
  });
  afterAll(async () => {
    await setup.processes.stop();
    await setup.host.stop();
  });
  return setup;
}

const isPartial = expect.stringMatching(/^directory-0f1e2d3c\.db\.partial-/);

describe('a build that gets SIGTERM while it downloads', () => {
  const setup = useProcesses();
  let build: Started;
  let before: Folder;
  let exit: Exit;

  beforeAll(async () => {
    const { host, mirrorDir, processes } = setup;
    const held = host.hold('download 5');
    build = processes.build(host, mirrorDir, SCHEDULED_EXPORT);
    await held.reached;
    before = await look(mirrorDir);
    build.kill('SIGTERM');
    exit = await build.closed;
  });

  it('ends by itself with 143, after saying why', () => {
    expect(exit).toEqual({ code: 143, signal: null });
    expect(build.messages.at(-1)).toBe('Stopped by SIGTERM.');
  });

  it('takes its unfinished file, its lease, and its progress with it', async () => {
    expect(before.files).toEqual([isPartial]);
    expect(before.leaseExpiry).toBeDefined();
    expect(before.progress).toMatchObject({ phase: 'downloading' });
    expect(await look(setup.mirrorDir)).toEqual({ files: [], job: { failures: 0 } });
  });
});

describe.each(['pending', 'observed'] as const)('server dies at startup (%s)', (disconnect) => {
  const setup = useProcesses();
  let build: Started;
  let exit: Exit;

  beforeAll(async () => {
    const { host, mirrorDir, processes } = setup;
    build = processes.build(host, mirrorDir, SCHEDULED_EXPORT, { disconnect });
    exit = await build.exited; // Node reports no `close` once a channel is closed this early
  });

  it('ends by itself with 143 and downloads nothing', async () => {
    expect(exit).toEqual({ code: 143, signal: null });
    expect(setup.host.requests).toEqual([]);
    expect(await look(setup.mirrorDir)).toEqual({ files: [], job: { failures: 0 } });
  });
});

describe('a build that is killed while it downloads', () => {
  const setup = useProcesses();
  let killed: Exit;
  let requestsBefore: number;

  beforeAll(async () => {
    const { host, mirrorDir, processes } = setup;
    const held = host.hold('download 5');
    const build = processes.build(host, mirrorDir, SCHEDULED_EXPORT);
    await held.reached;
    build.kill('SIGKILL');
    killed = await build.exited;
    requestsBefore = host.requests.length;
  });

  it('leaves its file and its lease behind', async () => {
    expect(killed).toEqual({ code: null, signal: 'SIGKILL' });
    const { files, leaseExpiry } = await look(setup.mirrorDir);
    expect(files).toEqual([isPartial]);
    expect(leaseExpiry).toBeDefined();
  });

  describe('and the one a server starts right after it', () => {
    let exit: Exit;

    beforeAll(async () => {
      const { host, mirrorDir, processes } = setup;
      exit = await processes.build(host, mirrorDir, SCHEDULED_EXPORT).exited;
    });

    it('takes the lease for a running build’s and downloads nothing', async () => {
      expect(exit).toEqual(SUCCESS);
      expect(setup.host.requests).toHaveLength(requestsBefore);
      expect((await look(setup.mirrorDir)).files).toEqual([isPartial]);
    });
  });

  describe('and the one a server starts two minutes later', () => {
    let exit: Exit;

    beforeAll(async () => {
      const { host, mirrorDir, processes } = setup;
      const options = { clockAheadMs: LEASE_MS }; // the lease was last renewed before now
      exit = await processes.build(host, mirrorDir, SCHEDULED_EXPORT, options).exited;
    });

    it('clears up and publishes', async () => {
      expect(exit).toEqual(SUCCESS);
      expect(setup.host.requests.slice(requestsBefore)).toHaveLength(1 + DOWNLOADS);
      expect(await look(setup.mirrorDir, LEASE_MS)).toEqual({
        files: ['current.json', FIRST_FILE],
        job: { failures: 0, lastSuccessAt: expect.any(Number) },
      });
      expect(await serving(setup.mirrorDir)).toMatchObject({
        etag: EXPORT_ETAG,
        counts: { facilities: 10 },
      });
    });
  });
});

describe('two operators who build one folder at the same time', () => {
  const setup = useProcesses();
  let builds: Started[];
  let release: () => void;

  beforeAll(async () => {
    const { host, mirrorDir, processes } = setup;
    const held = host.hold('download 5');
    release = held.release;
    builds = [processes.build(host, mirrorDir, []), processes.build(host, mirrorDir, [])];
    const waiting = builds.map((build) => build.printed(/Waiting for it to finish/));
    await Promise.all([held.reached, Promise.race(waiting)]);
  });

  it('start one download', () => {
    expect(setup.host.requests).toEqual([
      'HEAD',
      ...Array.from({ length: 6 }, (_, index) => `download ${index}`),
    ]);
  });

  describe('once it is done', () => {
    let exits: Exit[];

    beforeAll(async () => {
      release();
      exits = await Promise.all(builds.map(({ closed }) => closed));
    });

    it('both succeed', async () => {
      expect(exits).toEqual([SUCCESS, SUCCESS]);
      expect((await look(setup.mirrorDir)).files).toEqual([
        'current.json',
        FIRST_FILE,
        'listed.json',
      ]);
    });

    it('have downloaded the export and each page list once between them', () => {
      const { host } = setup;
      expect(host.downloads).toBe(DOWNLOADS);
      expect(host.requests.filter((name) => name === 'HEAD')).toHaveLength(2);
      expect(host.requests).toContain(INDEX);
      for (const path of PAGE_LISTS) {
        expect(host.requests.filter((name) => name === path)).toHaveLength(1);
      }
    });

    it('have been told which of them did the work', () => {
      const saying = (start: string) =>
        builds.filter(({ messages }) => messages.some((message) => message.startsWith(start)));
      const [built, ...otherBuilt] = saying('The directory now holds the export of 2026-12-21');
      const [waited, ...otherWaited] = saying('The export of 2026-12-21 is still the latest');
      expect([...otherBuilt, ...otherWaited]).toEqual([]);
      expect(built).toBeDefined();
      expect(waited).toBeDefined();
      expect(waited).not.toBe(built);
    });
  });
});

describe('a build whose disk fills', () => {
  const setup = useProcesses();
  /** Makes a database of over 2 MB, twice what the process may write to one file. */
  const LARGER = { Campsites: 8_000, CampsiteAttributes: 8_000 };
  let build: Started;
  let exit: Exit;

  beforeAll(async () => {
    const { host, mirrorDir, processes } = setup;
    await host.build(mirrorDir);
    host.publish('"larger-1"', LARGER);
    build = processes.build(host, mirrorDir, SCHEDULED_EXPORT, { fileLimitKb: 1_000 });
    exit = await build.closed;
  });

  it('fails with 1 and gives the disk’s error as the reason, in the log and on record', async () => {
    expect(exit).toEqual({ code: 1, signal: null });
    expect(build.messages.at(-1)).toMatch(/disk/i);
    const { job, leaseExpiry } = await look(setup.mirrorDir);
    expect(job).toMatchObject({ failures: 1, lastError: build.messages.at(-1) });
    expect(leaseExpiry).toBeUndefined();
  });

  it('gives its room back and leaves the earlier directory serving', async () => {
    expect((await look(setup.mirrorDir)).files).toEqual(['current.json', FIRST_FILE]);
    expect(await serving(setup.mirrorDir)).toMatchObject({ etag: EXPORT_ETAG });
  });

  describe('and the next one, once there is room', () => {
    let next: Exit;

    beforeAll(async () => {
      const { host, mirrorDir, processes } = setup;
      next = await processes.build(host, mirrorDir, SCHEDULED_EXPORT).exited;
    });

    it('publishes the export', async () => {
      expect(next).toEqual(SUCCESS);
      expect(await serving(setup.mirrorDir)).toMatchObject({
        etag: '"larger-1"',
        counts: { campsites: 8_000 },
      });
    });
  });
});

describe('src/cli/build-directory.ts', () => {
  let processes: Processes;
  let help: Started;
  let mistyped: Started;
  let unwritable: Started;
  let exits: Exit[];

  beforeAll(async () => {
    processes = await Processes.open();
    const folder = tempDir();
    const file = join(folder, 'a file');
    writeFileSync(file, '');
    help = processes.entry(folder, ['--help']);
    mistyped = processes.entry(folder, ['--acept-shrink']);
    unwritable = processes.entry(join(file, 'mirror'), []);
    exits = await Promise.all([help, mistyped, unwritable].map(({ closed }) => closed));
  });
  afterAll(() => processes.stop());

  it('ends with the exit code of the run', () => {
    expect(exits.map(({ code }) => code)).toEqual([0, 2, 1]);
  });

  it('passes the command line on', () => {
    expect(help.output).toMatch(/^Usage: us-recreationgov-build /);
    expect(mistyped.output).toContain('--acept-shrink');
  });

  it('gives an operator the last line before it exits, as text', () => {
    expect(unwritable.output).toContain('Set RECREATION_MIRROR_DIR to a writable folder.');
    expect(unwritable.messages).toEqual([]);
  });
});

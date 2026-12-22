/**
 * @fileoverview Tests for when the server starts a build or a sitemap pass, how
 * it starts it, what it makes of how it ended, and what it leaves running. The
 * child process and the clock are fake; `control.db` and the folder are real.
 * What a real child does is in `tests/cli/`.
 * @module tests/services/directory/refresh-scheduler.test
 */

import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, readdirSync, rmSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ControlDb } from '@/services/directory/control-db.js';
import { currentFile } from '@/services/directory/current-files.js';
import {
  type SchedulerOptions,
  startScheduler,
  stopScheduler,
  type Transport,
} from '@/services/directory/refresh-scheduler.js';
import { BuildBench, DAY, HOUR, MINUTE, START } from '../../fixtures/build-bench.js';
import { tempDir } from '../../fixtures/temp-dir.js';

const ENTRY = '/app/dist/cli/build-directory.js';

/** One turn of the event loop, which the fake clock leaves alone. */
const turn = () => new Promise((resolve) => setImmediate(resolve));

/** A child process that does nothing until the test, or a signal it obeys, ends it. */
class FakeChild extends EventEmitter {
  readonly args: readonly string[];
  readonly channel: { unref?: () => void } = {};
  readonly command: string;
  exitCode: number | null = null;
  /** Whether it still keeps the server's process alive. */
  isHeld = true;
  readonly job: string | undefined;
  /** Signals that end it. */
  obeys: readonly string[] = ['SIGTERM', 'SIGKILL'];
  readonly options: SpawnOptions;
  signalCode: NodeJS.Signals | null = null;
  /** Signals it was sent. */
  readonly signals: NodeJS.Signals[] = [];
  readonly startedAt = Date.now();

  constructor(command: string, args: readonly string[], options: SpawnOptions) {
    super();
    this.command = command;
    this.args = args;
    this.options = options;
    this.job = args.at(-1);
  }

  end(exitCode: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = exitCode;
    this.signalCode = signal;
    this.emit('exit', exitCode, signal);
  }

  kill(signal: NodeJS.Signals): boolean {
    this.signals.push(signal);
    if (this.obeys.includes(signal)) setImmediate(() => this.end(null, signal));
    return true;
  }

  unref(): void {
    this.isHeld = false;
  }
}

interface SchedulerSetup extends Partial<SchedulerOptions> {
  /** Time at the start; {@link START} by default. */
  at?: number;
  /** Whether the folder holds the directory whose last check was at {@link START}. */
  isBuilt?: boolean;
  transport?: Transport;
}

class SchedulerBench {
  readonly children: FakeChild[] = [];
  /** `control.db`, the folder, and the log; its clock is the fake one. */
  readonly files: BuildBench;
  /** One per time the scheduler opened `control.db`, settled once it is done with it. */
  readonly #looks: Promise<void>[] = [];

  private constructor(files: BuildBench) {
    this.files = files;
  }

  /** Opens a bench with a stopped clock. The scheduler isn't started. */
  static async open({ at = START, isBuilt = false }: SchedulerSetup = {}): Promise<SchedulerBench> {
    const files = isBuilt ? await BuildBench.openBuilt() : await BuildBench.open();
    vi.useFakeTimers({
      now: at,
      toFake: ['Date', 'clearInterval', 'clearTimeout', 'setInterval', 'setTimeout'],
    });
    Object.defineProperty(files, 'now', { get: () => Date.now() });
    const bench = new SchedulerBench(files);
    bench.#watchLooks();
    return bench;
  }

  /** Opens a bench and starts the scheduler, which has had its first look then. */
  static async start(setup: SchedulerSetup = {}): Promise<SchedulerBench> {
    const bench = await SchedulerBench.open(setup);
    await bench.start(setup);
    return bench;
  }

  start({ at, isBuilt, transport = 'http', ...options }: SchedulerSetup = {}): Promise<void> {
    return startScheduler(transport, { ...this.surroundings, entry: ENTRY, ...options });
  }

  /** What the scheduler gets instead of the real world. */
  get surroundings() {
    return {
      autoBuild: true,
      log: this.files.log,
      mirrorDir: this.files.mirrorDir,
      now: () => Date.now(),
      spawn: this.spawn,
    } satisfies Partial<SchedulerOptions>;
  }

  readonly spawn: SchedulerOptions['spawn'] = (command, args, options) => {
    const child = new FakeChild(command, args, options);
    this.children.push(child);
    return child as unknown as ChildProcess;
  };

  /** The jobs started so far, in order. */
  get jobs(): (string | undefined)[] {
    return this.children.map(({ job }) => job);
  }

  /** The latest child that runs `job`. */
  child(job: 'export' | 'sitemaps'): FakeChild {
    const child = this.children.findLast((candidate) => candidate.job === job);
    if (!child) throw new Error(`No ${job} process was started.`);
    return child;
  }

  /**
   * Lets time pass, finishing every look at what is due before it goes on. It
   * stops at each whole minute, which is when everything in these tests is due.
   */
  async elapse(ms: number): Promise<void> {
    for (const end = Date.now() + ms; Date.now() < end; ) {
      const before = this.#looks.length;
      const timers = vi.getTimerCount();
      vi.advanceTimersByTime(Math.min(MINUTE - (Date.now() % MINUTE), end - Date.now()));
      // Any timer that went off leads to a look: the scheduler's own, or that of a job it then ends.
      if (vi.getTimerCount() < timers) await this.#lookAfter(before);
    }
  }

  /** Ends a child in a way the scheduler has to look into. */
  async fail(child: FakeChild, end: (child: FakeChild) => void): Promise<void> {
    const before = this.#looks.length;
    end(child);
    await this.#lookAfter(before);
  }

  /** Waits for anything the scheduler has begun by itself, if there is something. */
  async settle(): Promise<void> {
    await turn(); // a step in its queue opens `control.db` within the turn
    await Promise.all(this.#looks);
    await turn();
  }

  /** Waits for a look that began after the first `count`. */
  async #lookAfter(count: number): Promise<void> {
    while (this.#looks.length <= count) await turn();
    await this.#looks.at(-1);
    await turn();
  }

  #watchLooks(): void {
    const open = ControlDb.open.bind(ControlDb);
    const spy = vi.spyOn(ControlDb, 'open').mockImplementation(async (...args) => {
      const look = Promise.withResolvers<void>();
      this.#looks.push(look.promise);
      try {
        const control = await open(...args);
        const close = control.close.bind(control);
        control.close = () => {
          close();
          look.resolve();
        };
        return control;
      } catch (error) {
        look.resolve();
        throw error;
      }
    });
    onTestFinished(() => spy.mockRestore());
  }
}

afterEach(async () => {
  await stopScheduler();
  vi.useRealTimers();
});

describe('at the start of the server', () => {
  it('a folder without a directory gets both jobs, and the log says what is coming', async () => {
    const { children, files, jobs } = await SchedulerBench.start();
    expect(jobs).toEqual(['export', 'sitemaps']);
    expect(children.map(({ startedAt }) => startedAt)).toEqual([START, START]);
    expect(files.logged).toHaveLength(1);
    expect(files.logged[0]?.level).toBe('notice');
    expect(files.logged[0]?.message).toContain('171 MB');
    expect(files.logged[0]?.message).toContain(files.mirrorDir);
  });

  it('a current directory gets only the page lists nobody has read yet', async () => {
    const { files, jobs } = await SchedulerBench.start({ at: START + HOUR, isBuilt: true });
    expect(jobs).toEqual(['sitemaps']);
    expect(files.logged).toEqual([]);
  });

  it('a directory a day old is checked against the export, and the log says what that may cost', async () => {
    const { files, jobs } = await SchedulerBench.start({ at: START + DAY, isBuilt: true });
    expect(jobs).toContain('export');
    expect(files.logged).toEqual([
      { level: 'info', message: expect.stringContaining('171 MB'), details: undefined },
    ]);
  });

  it('nothing starts when everything was checked within the day', async () => {
    const bench = await SchedulerBench.open({ isBuilt: true });
    bench.files.control.recordSuccess('sitemaps');
    vi.setSystemTime(START + DAY - 1);
    await bench.start();
    expect(bench.jobs).toEqual([]);
  });

  it.each([
    ['deleted', (bench: BuildBench) => rmSync(currentFile(bench.dir))],
    ['damaged', (bench: BuildBench) => truncateSync(join(bench.dir, 'directory-0f1e2d3c.db'), 0)],
  ])(
    'a directory that was %s is built again, though its last check is recent',
    async (_how, spoil) => {
      const bench = await SchedulerBench.open({ at: START + HOUR, isBuilt: true });
      bench.files.control.recordSuccess('sitemaps');
      spoil(bench.files);
      await bench.start();
      expect(bench.jobs).toEqual(['export']);
    },
  );

  it('a first build that failed waits for its next attempt', async () => {
    const bench = await SchedulerBench.open();
    bench.files.control.recordFailure('export', 'The host is down.');
    vi.setSystemTime(START + 14 * MINUTE);
    await bench.start();
    expect(bench.jobs).toEqual(['sitemaps']);
    await bench.elapse(MINUTE);
    expect(bench.child('export').startedAt).toBe(START + 15 * MINUTE);
  });

  it('nothing at all happens with automatic building off', async () => {
    const bench = await SchedulerBench.open();
    const mirrorDir = join(tempDir(), 'mirror');
    await bench.start({ autoBuild: false, mirrorDir });
    expect(bench.jobs).toEqual([]);
    expect(vi.getTimerCount()).toBe(0); // so nothing ever will
    expect(existsSync(mirrorDir)).toBe(false);
  });
});

describe('a child process', () => {
  it('runs the build script for one job, on this server’s folder', async () => {
    vi.stubEnv('HTTPS_PROXY', 'http://proxy.example:3128');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const { children, files } = await SchedulerBench.start();
    expect(children.map(({ args }) => args.slice(-3))).toEqual([
      [ENTRY, '--scheduled', 'export'],
      [ENTRY, '--scheduled', 'sitemaps'],
    ]);
    for (const { command, options } of children) {
      expect(command).toBe(process.execPath);
      expect(options.env).toMatchObject({
        HTTPS_PROXY: 'http://proxy.example:3128',
        RECREATION_MIRROR_DIR: files.mirrorDir,
      });
    }
  });

  it('is by default the script that is there', async () => {
    const bench = await SchedulerBench.open();
    await startScheduler('http', bench.surroundings);
    const entry = bench.child('export').args.at(-3) ?? '';
    expect(entry).toMatch(/\/src\/cli\/build-directory\.ts$/);
    expect(existsSync(entry)).toBe(true);
  });

  it('gets this process’s runtime flags, and on Bun the small heap once', async () => {
    const { execArgv } = process;
    onTestFinished(() => {
      process.execArgv = execArgv;
    });
    const bench = await SchedulerBench.open();
    const flagsUnder = async (flags: string[]) => {
      process.execArgv = flags;
      await bench.start();
      await stopScheduler();
      return bench.child('export').args.slice(0, -3);
    };
    const isBun = process.versions.bun !== undefined;
    const hooks = ['--import', 'file:///hooks.js'];
    expect(await flagsUnder(hooks)).toEqual(isBun ? ['--smol', ...hooks] : hooks);
    expect(await flagsUnder(['--smol'])).toEqual(['--smol']);
  });

  it('ends with an HTTP server, which it can’t outlive or keep open', async () => {
    const { children } = await SchedulerBench.start({ transport: 'http' });
    expect(children).toHaveLength(2);
    for (const { isHeld, options } of children) {
      expect(options.detached).toBe(false);
      // Errors go to the server's stderr, and the channel tells it when the server is gone.
      expect(options.stdio).toEqual(['ignore', 'ignore', 'inherit', 'ipc']);
      expect(isHeld).toBe(false);
    }
  });

  it('outlives a stdio server when it builds, and leaves its streams alone', async () => {
    const bench = await SchedulerBench.start({ transport: 'stdio' });
    const build = bench.child('export');
    expect(build.options.detached).toBe(true);
    expect(build.options.stdio).toBe('ignore');
    expect(build.isHeld).toBe(false);
    // A pass keeps what it has read, so it can end with the server.
    const pass = bench.child('sitemaps');
    expect(pass.options.detached).toBe(false);
    expect(pass.options.stdio).toEqual(['ignore', 'ignore', 'inherit', 'ipc']); // stdout is the client's
    expect(pass.isHeld).toBe(false);
  });
});

describe('a server that keeps running', () => {
  it('starts each job 24 hours after its last check, to the minute', async () => {
    const bench = await SchedulerBench.open({ at: START + 5 * MINUTE, isBuilt: true });
    bench.files.control.recordSuccess('sitemaps');
    vi.setSystemTime(START + DAY - 20 * MINUTE);
    await bench.start();
    await bench.elapse(20 * MINUTE - 1);
    expect(bench.jobs).toEqual([]);
    await bench.elapse(30 * MINUTE);
    expect(bench.children.map(({ job, startedAt }) => [job, startedAt - START - DAY])).toEqual([
      ['export', 0],
      ['sitemaps', 5 * MINUTE],
    ]);
  });

  it('notices within 15 minutes that days went by while the machine slept', async () => {
    const bench = await SchedulerBench.open({ isBuilt: true });
    bench.files.control.recordSuccess('sitemaps');
    await bench.start();
    vi.setSystemTime(START + 3 * DAY);
    await bench.elapse(15 * MINUTE);
    expect(bench.jobs).toEqual(['export', 'sitemaps']);
  });

  it('runs a job once at a time, for as long as it may take', async () => {
    const bench = await SchedulerBench.start();
    await bench.elapse(20 * MINUTE);
    expect(bench.jobs).toEqual(['export', 'sitemaps']);
    await bench.elapse(10 * MINUTE);
    expect(bench.jobs.filter((job) => job === 'export')).toHaveLength(1);
  });

  it.each<[job: 'export' | 'sitemaps', transport: Transport, deadline: number]>([
    ['export', 'http', 30 * MINUTE],
    ['export', 'stdio', 30 * MINUTE],
    ['sitemaps', 'http', 20 * MINUTE],
    ['sitemaps', 'stdio', 20 * MINUTE],
  ])(
    'ends a stuck %s job over %s a minute after its deadline, and tries again later',
    async (job, transport, deadline) => {
      const bench = await SchedulerBench.start({ transport });
      const stuck = bench.child(job);
      stuck.obeys = ['SIGKILL']; // its thread never gets back to its own deadline, or to a SIGTERM
      await bench.elapse(deadline + MINUTE - 1);
      expect(stuck.signals).toEqual([]);
      await bench.elapse(1);
      expect(stuck.signals).toEqual(['SIGKILL']);
      expect(bench.files.control.job(job)).toMatchObject({
        failures: 1,
        lastError: `The ${job} process ended unexpectedly (stopped a minute after its deadline).`,
        nextAttemptAt: START + deadline + 16 * MINUTE,
      });
      await bench.elapse(15 * MINUTE);
      expect(bench.child(job).startedAt).toBe(START + deadline + 16 * MINUTE);
    },
  );

  it('leaves the end of a job alone that reached its deadline by itself', async () => {
    const bench = await SchedulerBench.start();
    const { control } = bench.files;
    await bench.elapse(20 * MINUTE);
    control.recordFailure('sitemaps', 'It took too long.');
    const pass = bench.child('sitemaps');
    await bench.fail(pass, (failed) => failed.end(1));
    await bench.elapse(5 * MINUTE);
    expect(pass.signals).toEqual([]);
    expect(control.job('sitemaps')).toMatchObject({ failures: 1, lastError: 'It took too long.' });
  });

  it('leaves a job to another server that is on it, and to the outcome that one records', async () => {
    const bench = await SchedulerBench.open({ at: START + DAY, isBuilt: true });
    const { control } = bench.files;
    control.recordSuccess('sitemaps');
    expect(control.claimLease('export', 'other server')).toBe(true);
    await bench.start();
    expect(bench.jobs).toEqual([]);
    await bench.elapse(MINUTE);
    control.releaseLease('export', 'other server', () => control.recordSuccess('export'));
    await bench.elapse(HOUR);
    expect(bench.jobs).toEqual([]);
  });

  it('takes a job over from another server that was killed', async () => {
    const bench = await SchedulerBench.open();
    bench.files.control.claimLease('export', 'killed');
    await bench.start();
    expect(bench.jobs).toEqual(['sitemaps']);
    await bench.elapse(15 * MINUTE);
    expect(bench.jobs).toEqual(['sitemaps', 'export']);
  });

  it('puts a build off once two in a row died without a word', async () => {
    const bench = await SchedulerBench.open();
    const { control } = bench.files;
    /** A build that a stdio session left behind, and that was killed after the session ended. */
    const dieUnseen = () => {
      control.claimLease('export', 'killed');
      vi.advanceTimersByTime(2 * MINUTE);
    };
    dieUnseen();
    await bench.start();
    expect(bench.jobs).toEqual(['export', 'sitemaps']);
    expect(control.job('export')).toMatchObject({
      failures: 1,
      lastError: 'The last export process stopped without finishing.',
    });
    await stopScheduler();
    dieUnseen();
    await bench.start();
    expect(bench.jobs).toEqual(['export', 'sitemaps', 'sitemaps']);
    expect(control.job('export')).toMatchObject({
      failures: 2,
      nextAttemptAt: Date.now() + 30 * MINUTE,
    });
  });
});

describe('a job that has ended', () => {
  /** Runs one export build due at the start; the page lists are current. */
  const startExport = async (setup: SchedulerSetup = {}) => {
    const bench = await SchedulerBench.open({ at: START + DAY, isBuilt: true });
    bench.files.control.recordSuccess('sitemaps');
    await bench.start(setup);
    expect(bench.jobs).toEqual(['export']);
    return { bench, child: bench.child('export'), control: bench.files.control };
  };

  it('well isn’t started again before the next day', async () => {
    const { bench, child, control } = await startExport();
    await bench.elapse(2 * MINUTE);
    control.recordSuccess('export');
    child.end(0);
    await bench.elapse(HOUR);
    expect(bench.jobs).toEqual(['export']);
    expect(control.job('export')).toEqual({
      failures: 0,
      lastSuccessAt: START + DAY + 2 * MINUTE,
    });
  });

  it('without doing anything is started again, but not within the minute', async () => {
    const { bench, child, control } = await startExport();
    child.end(0); // as one that found the lease taken
    await bench.elapse(MINUTE - 1);
    expect(bench.jobs).toEqual(['export']);
    await bench.elapse(14 * MINUTE + 1);
    expect(bench.jobs).toEqual(['export', 'export']);
    expect(control.job('export').failures).toBe(0);
  });

  it('with a failure it recorded waits 15 minutes, then 30', async () => {
    const { bench, child, control } = await startExport();
    control.recordFailure('export', 'The host is down.');
    await bench.fail(child, (failed) => failed.end(1));
    expect(control.job('export')).toMatchObject({ failures: 1, lastError: 'The host is down.' });

    await bench.elapse(15 * MINUTE);
    expect(bench.jobs).toEqual(['export', 'export']);
    control.recordFailure('export', 'The host is still down.');
    await bench.fail(bench.child('export'), (failed) => failed.end(1));
    await bench.elapse(45 * MINUTE);
    expect(bench.children.map(({ startedAt }) => (startedAt - START - DAY) / MINUTE)).toEqual([
      0, 15, 45,
    ]);
    // The child has said it all.
    expect(bench.files.logged.filter(({ level }) => level === 'warning')).toEqual([]);
  });

  it.each<[how: string, end: (child: FakeChild) => void, reason: string]>([
    ['exits with code 1', (child) => child.end(1), 'exit code 1'],
    ['exits with code 2', (child) => child.end(2), 'exit code 2'],
    ['is interrupted', (child) => child.end(130), 'exit code 130'],
    ['exits after a SIGTERM', (child) => child.end(143), 'exit code 143'],
    ['is killed', (child) => child.end(null, 'SIGKILL'), 'SIGKILL'],
    ['crashes', (child) => child.end(null, 'SIGSEGV'), 'SIGSEGV'],
    [
      'can’t be started',
      (child) => child.emit('error', new Error('spawn /usr/bin/node EAGAIN')),
      'spawn /usr/bin/node EAGAIN',
    ],
  ])('without a record because it %s counts as failed', async (_how, end, reason) => {
    const { bench, child, control } = await startExport();
    await bench.elapse(MINUTE);
    await bench.fail(child, end);
    const message = `The export process ended unexpectedly (${reason}).`;
    expect(control.job('export')).toEqual({
      failures: 1,
      lastError: message,
      lastFailureAt: START + DAY + MINUTE,
      lastSuccessAt: START,
      nextAttemptAt: START + DAY + 16 * MINUTE,
    });
    expect(bench.files.logged.filter(({ level }) => level === 'warning')).toEqual([
      { level: 'warning', message, details: undefined },
    ]);
    await bench.elapse(15 * MINUTE - 1);
    expect(bench.jobs).toEqual(['export']);
    await bench.elapse(1);
    expect(bench.jobs).toEqual(['export', 'export']);
  });

  it('counts once when it reports an error and then exits', async () => {
    const { bench, child, control } = await startExport();
    await bench.fail(child, (failed) => failed.emit('error', new Error('kill EPERM')));
    await bench.fail(child, (failed) => failed.end(1));
    expect(control.job('export').failures).toBe(1);
  });

  it('is tried again when no process could be made for it', async () => {
    let isFull = true;
    const bench = await SchedulerBench.open({ at: START + HOUR, isBuilt: true });
    await bench.start({
      spawn: (...args) => {
        if (isFull) throw new Error('spawn EMFILE');
        return bench.spawn(...args);
      },
    });
    expect(bench.jobs).toEqual([]);
    expect(bench.files.logged.map(({ level }) => level)).toEqual(['warning']);
    isFull = false;
    await bench.elapse(15 * MINUTE);
    expect(bench.jobs).toEqual(['sitemaps']);
  });
});

describe('a folder that can’t be written', () => {
  it('stops no server, is reported once, and is tried again', async () => {
    const bench = await SchedulerBench.open();
    const parent = tempDir();
    const setLock = (isLocked: boolean) => chmodSync(parent, isLocked ? 0o500 : 0o700);
    setLock(true);
    await bench.start({ mirrorDir: join(parent, 'mirror') });
    await bench.elapse(HOUR);
    expect(bench.jobs).toEqual([]);
    expect(bench.files.logged).toEqual([
      {
        level: 'warning',
        message: expect.stringMatching(/^The directory can't be refreshed: .*EACCES/),
        details: undefined,
      },
    ]);
    expect(readdirSync(parent)).toEqual([]);

    setLock(false);
    await bench.elapse(15 * MINUTE);
    expect(bench.jobs).toEqual(['export', 'sitemaps']);
  });

  // SQLite opens a read-only file without an error.
  it('starts no process either when only its control file is read-only', async () => {
    const bench = await SchedulerBench.open();
    const file = join(bench.files.dir, 'control.db');
    chmodSync(file, 0o400);
    onTestFinished(() => chmodSync(file, 0o600));
    await bench.start();
    expect(bench.jobs).toEqual([]);
  });
});

describe('when the server stops', () => {
  it('its builds are told to, and what they leave is no failure', async () => {
    const bench = await SchedulerBench.start({ transport: 'http' });
    await stopScheduler();
    await bench.settle();
    expect(bench.children.map(({ signals }) => signals)).toEqual([['SIGTERM'], ['SIGTERM']]);
    expect(bench.files.control.job('export')).toEqual({ failures: 0 });
    expect(bench.files.control.job('sitemaps')).toEqual({ failures: 0 });
    expect(vi.getTimerCount()).toBe(0); // nothing is started any more, and no kill is pending
  });

  it('a build that doesn’t listen is killed after 5 seconds', async () => {
    const bench = await SchedulerBench.start({ transport: 'http' });
    const stubborn = bench.child('export');
    stubborn.obeys = ['SIGKILL'];
    let isStopped = false;
    const stopping = stopScheduler().then(() => {
      isStopped = true;
    });
    while (stubborn.signals.length === 0) await turn();
    vi.advanceTimersByTime(4_999);
    await turn();
    expect(stubborn.signals).toEqual(['SIGTERM']);
    expect(isStopped).toBe(false);
    vi.advanceTimersByTime(1);
    expect(stubborn.signals).toEqual(['SIGTERM', 'SIGKILL']);
    await stopping;
    expect(bench.child('sitemaps').signals).toEqual(['SIGTERM']);
  });

  it('over stdio the build goes on, and only the sitemap pass ends', async () => {
    const bench = await SchedulerBench.start({ transport: 'stdio' });
    await stopScheduler();
    expect(bench.child('export').signals).toEqual([]);
    expect(bench.child('sitemaps').signals).toEqual(['SIGTERM']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a job that has already ended is left alone', async () => {
    const bench = await SchedulerBench.start({ transport: 'http' });
    for (const child of bench.children) child.end(0);
    await stopScheduler();
    expect(bench.children.map(({ signals }) => signals)).toEqual([[], []]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('during the first look, that look starts nothing', async () => {
    const bench = await SchedulerBench.open();
    const starting = bench.start();
    await stopScheduler();
    await starting;
    expect(bench.jobs).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('nothing happens without a scheduler, or for the second time', async () => {
    await expect(stopScheduler()).resolves.toBeUndefined();
    await SchedulerBench.start();
    await stopScheduler();
    await expect(stopScheduler()).resolves.toBeUndefined();
  });
});

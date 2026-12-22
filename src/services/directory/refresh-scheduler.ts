/**
 * @fileoverview Decides when the directory and the page lists are due and starts
 * the child process that brings each up to date. Loading blocks its thread for
 * seconds, so none of the work happens in the server itself.
 * @module services/directory/refresh-scheduler
 */

import { type ChildProcess, type SpawnOptions, spawn } from 'node:child_process';
import { once } from 'node:events';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runtimeCaps } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import { ControlDb, type JobName, nextDueAt } from './control-db.js';
import { versionDir } from './current-files.js';
import { findGeneration } from './generation.js';
import { SCHEDULED_DEADLINE_MS } from './job-runner.js';
import { type DirectoryLog, describeFailure, frameworkLog } from './log.js';

/** Longest time between two looks at what is due. */
const CHECK_EVERY_MS = 15 * 60 * 1000;
/** Shortest time between two looks, which also spaces out restarts of a child that ends at once. */
const MIN_DELAY_MS = 60 * 1000;
/** How long a child gets to finish its current step after SIGTERM. */
const STOP_GRACE_MS = 5_000;
/**
 * How long after its deadline a child is still given to end by itself. One whose
 * thread is stuck runs no timer and hears no signal it could handle.
 */
const OVERDUE_GRACE_MS = 60 * 1000;

/** The transports, by the framework's names. */
export type Transport = 'http' | 'stdio';

/** What the scheduler needs from its surroundings; every member has a default. */
export interface SchedulerOptions {
  autoBuild: boolean;
  /** The compiled `us-recreationgov-build` script. */
  entry: string;
  log: DirectoryLog;
  mirrorDir: string;
  now: () => number;
  spawn: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
}

interface RunningJob {
  child: ChildProcess;
  isDetached: boolean;
  /** Ends the child when it outlives its deadline. */
  overdue: NodeJS.Timeout;
}

class RefreshScheduler {
  readonly #dir: string;
  readonly #options: SchedulerOptions;
  readonly #running = new Map<JobName, RunningJob>();
  readonly #transport: Transport;
  #isStopped = false;
  /** The last problem logged, so that one that lasts is logged once. */
  #problem: string | undefined;
  #queue: Promise<void> = Promise.resolve();
  #timer: NodeJS.Timeout | undefined;

  constructor(transport: Transport, options: SchedulerOptions) {
    this.#transport = transport;
    this.#options = options;
    this.#dir = versionDir(options.mirrorDir);
  }

  /** Starts whatever is due, then sleeps until something else is. */
  check(): Promise<void> {
    return this.#enqueue(async () => {
      this.#sleep(CHECK_EVERY_MS);
      this.#sleep(await this.#startDueJobs());
    });
  }

  /** Runs one step after the last, so that a child's end never overlaps a look at what is due. */
  #enqueue(step: () => Promise<void>): Promise<void> {
    this.#queue = this.#queue.then(step).catch((error: unknown) => {
      this.#report(`The directory can't be refreshed: ${describeFailure(error)}`);
    });
    return this.#queue;
  }

  async stop(): Promise<void> {
    this.#isStopped = true;
    clearTimeout(this.#timer);
    await this.#queue;
    for (const { overdue } of this.#running.values()) clearTimeout(overdue);
    // A detached build is left to finish; ending it here would throw the download away.
    const attached = [...this.#running.values()].filter(({ isDetached }) => !isDetached);
    await Promise.all(attached.map(({ child }) => terminate(child)));
  }

  #sleep(delayMs: number): void {
    if (this.#isStopped) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.check(), delayMs);
    this.#timer.unref();
  }

  /** Returns how long until the next look. */
  async #startDueJobs(): Promise<number> {
    const { now } = this.#options;
    const hasDirectory = (await findGeneration(this.#dir)) !== undefined;
    const control = await ControlDb.open(this.#dir, now);
    try {
      this.#problem = undefined;
      let next = now() + CHECK_EVERY_MS;
      for (const job of ['export', 'sitemaps'] as const) {
        // A lease held elsewhere means another server is on it.
        if (this.#isStopped || this.#running.has(job)) continue;
        if (control.leaseExpiry(job) !== undefined) continue;
        control.recordAbandoned(job);
        const record = control.job(job);
        // A directory that went missing after a good check isn't due by the clock, but it is needed now.
        const isMissing = job === 'export' && !hasDirectory;
        const dueAt = isMissing ? (record.nextAttemptAt ?? 0) : nextDueAt(record);
        if (dueAt <= now()) this.#start(job, hasDirectory);
        else next = Math.min(next, dueAt);
      }
      return Math.max(MIN_DELAY_MS, next - now());
    } finally {
      control.close();
    }
  }

  #start(job: JobName, hasDirectory: boolean): void {
    const { entry, log, mirrorDir, now } = this.#options;
    /**
     * A stdio session often ends before a build does, and one that is killed
     * each time never lands. A sitemap pass keeps what it has read, so it can stop.
     */
    const isDetached = this.#transport === 'stdio' && job === 'export';
    if (job === 'export') {
      if (hasDirectory) {
        log(
          'info',
          `Checking for a newer Recreation.gov directory for ${mirrorDir}: about 171 MB to download if there is one.`,
        );
      } else {
        log(
          'notice',
          `Building the Recreation.gov directory in ${mirrorDir}: about 171 MB to download, once.`,
        );
      }
    }
    const startedAt = now();
    const { execArgv } = process;
    // Bun's default heap growth takes the build well past 500 MB.
    const flags = runtimeCaps.isBun && !execArgv.includes('--smol') ? ['--smol'] : [];
    const child = this.#options.spawn(
      process.execPath,
      [...flags, ...execArgv, entry, '--scheduled', job],
      {
        detached: isDetached,
        env: { ...process.env, RECREATION_MIRROR_DIR: mirrorDir },
        // The channel tells an attached child when the server is gone.
        stdio: isDetached ? 'ignore' : ['ignore', 'ignore', 'inherit', 'ipc'],
        windowsHide: true,
      },
    );
    let stopped: string | undefined;
    const overdue = setTimeout(() => {
      stopped = 'stopped a minute after its deadline';
      child.kill('SIGKILL');
    }, SCHEDULED_DEADLINE_MS[job] + OVERDUE_GRACE_MS);
    overdue.unref();
    this.#running.set(job, { child, isDetached, overdue });
    const ended = (failure: string | undefined) => {
      clearTimeout(overdue);
      this.#ended(job, startedAt, failure);
    };
    child.once('error', (error) => ended(describeFailure(error)));
    child.once('exit', (code, signal) =>
      ended(code === 0 ? undefined : (stopped ?? signal ?? `exit code ${code}`)),
    );
    child.unref();
    // Bun's channel has no `unref`, and doesn't hold the process open.
    child.channel?.unref?.();
  }

  /**
   * Looks again once a job ends. A child records its own failures; one that was
   * killed or crashed can't, and without a record it would be started again at
   * full cost every time. An outcome recorded since it started, by the child or
   * by a process that took the job over, stands.
   */
  #ended(job: JobName, startedAt: number, failure: string | undefined): void {
    this.#running.delete(job);
    if (this.#isStopped) return;
    this.#sleep(MIN_DELAY_MS);
    if (failure !== undefined) {
      this.#enqueue(() => this.#recordCrash(job, startedAt, failure));
    }
  }

  async #recordCrash(job: JobName, startedAt: number, failure: string): Promise<void> {
    const control = await ControlDb.open(this.#dir, this.#options.now);
    try {
      const { lastFailureAt = 0, lastSuccessAt = 0 } = control.job(job);
      if (Math.max(lastFailureAt, lastSuccessAt) >= startedAt) return;
      const message = `The ${job} process ended unexpectedly (${failure}).`;
      control.recordFailure(job, message);
      this.#report(message);
    } finally {
      control.close();
    }
  }

  #report(problem: string): void {
    if (problem === this.#problem) return;
    this.#problem = problem;
    this.#options.log('warning', problem);
  }
}

/** Ends a child: SIGTERM, then SIGKILL when it doesn't finish in time. */
async function terminate(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  const killer = setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS);
  await exited;
  clearTimeout(killer);
}

let scheduler: RefreshScheduler | undefined;

/**
 * Starts keeping the directory current: whatever is due starts now, and a timer
 * that doesn't hold the process open starts the rest. Does nothing when
 * automatic building is off.
 */
export async function startScheduler(
  transport: Transport,
  options: Partial<SchedulerOptions> = {},
): Promise<void> {
  const { autoBuild, mirrorDir } = getServerConfig();
  const settings: SchedulerOptions = {
    autoBuild,
    // The script sits beside this module's folder with the same extension, `.js` once compiled.
    entry: fileURLToPath(
      new URL(`../../cli/build-directory${extname(import.meta.url)}`, import.meta.url),
    ),
    log: frameworkLog,
    mirrorDir,
    now: Date.now,
    spawn,
    ...options,
  };
  if (!settings.autoBuild) return;
  scheduler = new RefreshScheduler(transport, settings);
  await scheduler.check();
}

/** Clears the timer and ends attached children, waiting at most a few seconds. */
export async function stopScheduler(): Promise<void> {
  await scheduler?.stop();
  scheduler = undefined;
}

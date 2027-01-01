/**
 * @fileoverview The work of `us-recreationgov-build`, which an operator runs by
 * hand and the server runs as a child process. An operator gets both jobs in
 * turn, waits for a build that is already running, and has an hour; the server
 * asks for one job, leaves a running one alone, and allows half an hour.
 * @module cli/_run-build
 */

import { parseArgs } from 'node:util';
import { config } from '@cyanheads/mcp-ts-core/config';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import { hasReason } from '@/services/directory/build-errors.js';
import { ControlDb, type JobName } from '@/services/directory/control-db.js';
import { versionDir } from '@/services/directory/current-files.js';
import { type BuildOptions, buildDirectory } from '@/services/directory/directory-builder.js';
import { EXPORT_URL } from '@/services/directory/export-zip.js';
import { findGeneration } from '@/services/directory/generation.js';
import { sleep } from '@/services/directory/http-client.js';
import { SCHEDULED_DEADLINE_MS } from '@/services/directory/job-runner.js';
import { describeFailure, frameworkLog as log } from '@/services/directory/log.js';
import { CRAWL_DELAY_MS, syncSitemaps } from '@/services/directory/sitemap-sync.js';
import { SITE_URL } from '@/services/directory/types.js';
import { getVehiclePermits } from '@/services/history/booking-history.js';

/** A build run by hand gets twice as long as one the server starts. */
const OPERATOR_BUILD_MS = 60 * 60_000;
const LEASE_POLL_MS = 1_000;

const USAGE = `Usage: us-recreationgov-build [--accept-shrink]

Downloads the Recreation.gov directory when the daily export has changed, then
reads the list of pages. The folder is RECREATION_MIRROR_DIR, or this server's
folder in your cache directory.

  --accept-shrink   Accept an export much smaller than the last one
  --help            Show this text
`;

/** The hosts a build reads and how fast; tests point it at a local stand-in. */
export interface BuildSources extends Pick<BuildOptions, 'minimumRows' | 'getVehiclePermits'> {
  crawlDelayMs: number;
  exportUrl: string;
  siteUrl: string;
}

/** The run was stopped from outside, which is not a failure. */
class Interrupted extends Error {
  readonly exitCode: number;

  constructor(reason: string, exitCode: number) {
    super(`Stopped by ${reason}.`);
    this.exitCode = exitCode;
  }
}

interface Command {
  acceptShrink: boolean;
  /** The one job the server asked for; undefined when an operator runs both. */
  scheduled: JobName | undefined;
}

/**
 * Runs the command.
 *
 * @param args - The command line after the script's name. `--scheduled
 *   export|sitemaps` is the server's own use and isn't in the help text.
 * @returns The exit code: 0 when the directory is current, 1 when a job failed,
 *   2 for a bad command line, 130 or 143 when interrupted.
 */
export async function runBuild(
  args: string[],
  sources: Partial<BuildSources> = { getVehiclePermits },
): Promise<number> {
  const command = readCommand(args);
  if (typeof command === 'number') return command;
  let mirrorDir: string;
  try {
    ({ mirrorDir } = getServerConfig());
    // The server's log format belongs on stderr; an operator's terminal gets the readable one.
    await logger.initialize(config.logLevel, command.scheduled && 'stdio');
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    return 1;
  }

  const interruption = new AbortController();
  const stop = (reason: string, exitCode: number) => () =>
    interruption.abort(new Interrupted(reason, exitCode));
  process.once('SIGINT', stop('SIGINT', 130));
  process.once('SIGTERM', stop('SIGTERM', 143));
  // A server that dies without stopping its child would leave it holding the client's stderr.
  const stopWithServer = stop('the end of the server', 143);
  process.once('disconnect', stopWithServer);
  /**
   * Node clears a disconnected channel to null. Bun keeps the channel object
   * and can report it connected until the first read, after the export HEAD.
   * A write to a closed pipe fails even while disconnect is pending.
   */
  if (process.channel !== undefined && !process.connected) stopWithServer();
  else if (command.scheduled && process.send) {
    const send = process.send.bind(process);
    await new Promise<void>((resolve) => {
      send('ready', (error) => {
        if (error) stopWithServer();
        resolve();
      });
    });
  }
  // Listening keeps Node's channel open, and with it a finished run.
  process.channel?.unref?.();

  let control: ControlDb | undefined;
  try {
    control = await openControl(mirrorDir);
    await runJobs(command, control, mirrorDir, sources, interruption.signal);
    return 0;
  } catch (error) {
    if (interruption.signal.aborted) {
      const { exitCode, message } = interruption.signal.reason as Interrupted;
      log('notice', message);
      return exitCode;
    }
    log(await failureLevel(command, control, mirrorDir), describeFailure(error));
    return 1;
  } finally {
    control?.close();
    await logger.close();
  }
}

/** The parsed command line, or the exit code when there is nothing to run. */
function readCommand(args: string[]): Command | number {
  try {
    const { values } = parseArgs({
      args,
      options: {
        'accept-shrink': { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
        scheduled: { type: 'string' },
      },
    });
    if (values.help) {
      process.stdout.write(USAGE);
      return 0;
    }
    const { scheduled } = values;
    if (scheduled !== undefined && scheduled !== 'export' && scheduled !== 'sitemaps') {
      throw new TypeError(`Unknown job '${scheduled}'.`);
    }
    return { acceptShrink: values['accept-shrink'], scheduled };
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n\n${USAGE}`);
    return 2;
  }
}

async function openControl(mirrorDir: string): Promise<ControlDb> {
  try {
    return await ControlDb.open(versionDir(mirrorDir));
  } catch (error) {
    throw new Error(
      `The directory can't be written to ${mirrorDir}. Set RECREATION_MIRROR_DIR to a writable folder.`,
      { cause: error },
    );
  }
}

async function runJobs(
  { acceptShrink, scheduled }: Command,
  control: ControlDb,
  mirrorDir: string,
  sources: Partial<BuildSources>,
  signal: AbortSignal,
): Promise<void> {
  const deps = { fetch, log, now: Date.now, sleep };
  const shared = { control, mirrorDir, signal };
  const jobs = {
    export: async () => {
      const { generation, outcome } = await buildDirectory(deps, {
        ...shared,
        acceptShrink,
        deadlineMs: scheduled ? SCHEDULED_DEADLINE_MS.export : OPERATOR_BUILD_MS,
        exportUrl: EXPORT_URL,
        ...sources,
      });
      const { campsites, facilities } = generation.counts;
      log(
        outcome === 'published' ? 'notice' : 'info',
        outcome === 'published'
          ? `The directory now holds the export of ${generation.exportDate}: ${facilities} facilities and ${campsites} campsites.`
          : `The export of ${generation.exportDate} is still the latest.`,
      );
    },
    sitemaps: async () => {
      if (!scheduled) log('info', 'Reading the list of pages, which takes about four minutes.');
      const { expected, read } = await syncSitemaps(deps, {
        ...shared,
        crawlDelayMs: CRAWL_DELAY_MS,
        deadlineMs: SCHEDULED_DEADLINE_MS.sitemaps,
        siteUrl: SITE_URL,
        ...sources,
      });
      log('info', `Read ${read} page lists; ${expected - read} were already current.`);
    },
  } satisfies Record<JobName, () => Promise<void>>;

  if (scheduled) {
    try {
      await jobs[scheduled]();
    } catch (error) {
      // Another server got there first and is doing the same work.
      if (hasReason(error, 'lease_held')) return;
      // This run has given its own lease up, so one that is held is that of a server that took over.
      const isTakenOver =
        hasReason(error, 'lease_lost') || control.leaseExpiry(scheduled) !== undefined;
      if (signal.aborted || !isTakenOver) throw error;
      // Its outcome is the job's. An error exit here would have this server record a crash over it.
      log('info', `Leaving the ${scheduled} job to another process: ${describeFailure(error)}`);
    }
    return;
  }
  await whenFree(jobs.export, signal);
  await whenFree(jobs.sitemaps, signal);
}

/** Runs a job once no other process is running it. A lease outlives a killed holder by two minutes at most. */
async function whenFree(job: () => Promise<void>, signal: AbortSignal): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await job();
      return;
    } catch (error) {
      if (!hasReason(error, 'lease_held')) throw error;
      if (attempt === 0) log('info', `${error.message} Waiting for it to finish.`);
      await sleep(LEASE_POLL_MS, signal);
    }
  }
}

/** A scheduled job that keeps failing, or fails while a directory is serving, is no news for an error log. */
async function failureLevel(
  { scheduled }: Command,
  control: ControlDb | undefined,
  mirrorDir: string,
): Promise<'error' | 'warning'> {
  if (!scheduled) return 'error';
  const isRepeated = (control?.job(scheduled).failures ?? 0) > 1;
  return isRepeated || (await findGeneration(versionDir(mirrorDir))) ? 'warning' : 'error';
}

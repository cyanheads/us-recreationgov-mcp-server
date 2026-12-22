/**
 * @fileoverview Runs one background job from claim to record: takes its lease
 * and renews it on a timer, bounds it by a deadline, and writes how it ended to
 * `control.db` before giving the lease up.
 * @module services/directory/job-runner
 */

import { randomUUID } from 'node:crypto';
import { buildFailure } from './build-errors.js';
import { type ControlDb, type JobName, LEASE_RENEWAL_MS } from './control-db.js';
import { describeFailure } from './log.js';

const MINUTE_MS = 60_000;

/**
 * How long a job the server starts may take. It ends by itself then, even when
 * the server is gone. The export's download fits at 0.8 Mbit/s, and one that
 * stalls fails long before; a full sitemap pass is about four minutes of waiting
 * between requests.
 */
export const SCHEDULED_DEADLINE_MS: Readonly<Record<JobName, number>> = {
  export: 30 * MINUTE_MS,
  sitemaps: 20 * MINUTE_MS,
};

/** What a running job gets from its lease. */
export interface HeldLease {
  /** Runs a synchronous publishing step while no other process can take the lease. */
  publish: <T>(action: () => T) => T;
  /** Aborts on the caller's signal, on the deadline, and when the lease is lost. */
  signal: AbortSignal;
}

export interface JobOptions {
  control: ControlDb;
  deadlineMs: number;
  job: JobName;
  /** ETag of the export a failed attempt rejected, so that it isn't downloaded again. */
  rejectedEtag?: () => string | undefined;
  signal: AbortSignal;
}

/**
 * Claims the job's lease, runs `work` under it, and records the outcome as it
 * gives the lease up. An abort through `options.signal` isn't recorded, since
 * nothing failed. Neither is anything once another process has the lease: the
 * job is that process's to report, however this run ends.
 *
 * @throws {McpError} `lease_held` when another process has the lease, and
 *   whatever `work` throws.
 */
export async function runJob<T>(
  { control, deadlineMs, job, rejectedEtag, signal }: JobOptions,
  work: (lease: HeldLease) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const owner = randomUUID();
  if (!control.claimLease(job, owner)) {
    throw buildFailure('lease_held', `Another process is running the ${job} job.`);
  }
  const stop = new AbortController();
  const renewal = setInterval(() => {
    try {
      control.withLease(job, owner, () => undefined);
    } catch (error) {
      stop.abort(error);
    }
  }, LEASE_RENEWAL_MS);
  const deadline = setTimeout(() => {
    const minutes = Math.round(deadlineMs / 60_000);
    stop.abort(
      buildFailure('deadline_exceeded', `The ${job} job didn't finish within ${minutes} minutes.`),
    );
  }, deadlineMs);
  let record: (() => void) | undefined;
  try {
    const result = await work({
      publish: (action) => control.withLease(job, owner, action),
      signal: AbortSignal.any([signal, stop.signal]),
    });
    record = () => control.recordSuccess(job);
    return result;
  } catch (error) {
    if (!signal.aborted) {
      record = () => control.recordFailure(job, describeFailure(error), rejectedEtag?.());
    }
    throw error;
  } finally {
    clearInterval(renewal);
    clearTimeout(deadline);
    control.releaseLease(job, owner, record);
  }
}

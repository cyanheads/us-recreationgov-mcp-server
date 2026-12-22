/**
 * @fileoverview `control.db`: the leases that keep one process at a time building
 * or reading sitemaps, the progress others wait on, and the outcome of the last
 * attempt. Only processes that can write the folder open it.
 * @module services/directory/control-db
 */

import { join } from 'node:path';
import { openSqliteHandle, type SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import { buildFailure } from './build-errors.js';
import { isRecent } from './recorded-time.js';
import type { BuildPhase } from './types.js';

/** The two jobs, each with its own lease and schedule. */
export type JobName = 'export' | 'sitemaps';

/** How long a lease lasts without renewal; a killed holder blocks the others this long. */
export const LEASE_TTL_MS = 120_000;
export const LEASE_RENEWAL_MS = 15_000;

/** A job is due again this long after a check that succeeded. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FIRST_BACKOFF_MS = 15 * 60 * 1000;
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;

/** Daily exports in a row that must be too small before their size is taken as real. */
const SHRINKS_TO_ACCEPT = 7;

const TABLES_SQL = `
CREATE TABLE IF NOT EXISTS lease (
  job TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS job (
  job TEXT PRIMARY KEY,
  last_success_at INTEGER,
  failures INTEGER NOT NULL DEFAULT 0,
  last_failure_at INTEGER,
  next_attempt_at INTEGER,
  last_error TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS rejection (
  job TEXT PRIMARY KEY,
  etag TEXT NOT NULL,
  reason TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS progress (
  job TEXT PRIMARY KEY,
  phase TEXT NOT NULL,
  bytes_done INTEGER NOT NULL,
  bytes_total INTEGER,
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS shrink (etag TEXT PRIMARY KEY, seen_at INTEGER NOT NULL) STRICT;
`;

/**
 * The recorded outcome of a job's attempts. Times are epoch milliseconds; one
 * recorded while the clock ran ahead is left out.
 */
export interface JobRecord {
  /** Failed attempts since the last success. */
  failures: number;
  lastError?: string;
  lastFailureAt?: number;
  lastSuccessAt?: number;
  /** Set while the last attempt is a failure. */
  nextAttemptAt?: number;
  rejection?: Rejection;
}

/**
 * An export that failed a content check, so that it isn't downloaded again to
 * fail again. Kept until the next success, whatever else fails in between.
 */
export interface Rejection {
  etag: string;
  /** Why this export was rejected; `lastError` may be about something later. */
  reason: string;
}

/** How far the running build is. Times are epoch milliseconds. */
export interface BuildProgress {
  bytesDone: number;
  bytesTotal?: number;
  phase: BuildPhase;
  startedAt: number;
  updatedAt: number;
}

interface JobRow {
  failures: number;
  last_error: string | null;
  last_failure_at: number | null;
  last_success_at: number | null;
  next_attempt_at: number | null;
}

interface LeaseRow {
  expires_at: number;
  owner: string;
}

interface ProgressRow {
  bytes_done: number;
  bytes_total: number | null;
  phase: BuildPhase;
  started_at: number;
  updated_at: number;
}

/** When a job should next run, from its record. A job never attempted is due at once. */
export function nextDueAt(record: JobRecord): number {
  if (record.nextAttemptAt !== undefined) return record.nextAttemptAt;
  return record.lastSuccessAt === undefined ? 0 : record.lastSuccessAt + CHECK_INTERVAL_MS;
}

export class ControlDb {
  readonly #db: SqliteHandle;
  readonly #now: () => number;

  private constructor(db: SqliteHandle, now: () => number) {
    this.#db = db;
    this.#now = now;
  }

  /**
   * Opens or creates the file in a version folder, creating the folder too.
   *
   * @throws When the folder or the file can't be written.
   */
  static async open(dir: string, now: () => number = Date.now): Promise<ControlDb> {
    const db = await openSqliteHandle(join(dir, 'control.db'));
    try {
      // With every table there, creating them writes nothing, and a file SQLite could only open
      // for reading takes no write lock. The update changes no row, but such a file refuses it.
      db.transaction(
        () => db.exec(`${TABLES_SQL}UPDATE lease SET expires_at = 0 WHERE job = '';`),
        'immediate',
      );
      return new ControlDb(db, now);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  close(): void {
    this.#db.close();
  }

  // ── Leases ──────────────────────────────────────────────────────────

  /**
   * Takes the job's lease when it is free, lapsed, or already this owner's. A
   * new owner starts without the progress a killed one left behind.
   */
  claimLease(job: JobName, owner: string): boolean {
    return this.#db.transaction(() => {
      const lease = this.#lease(job);
      if (lease?.owner !== owner) {
        if (lease && this.#isHeld(lease)) return false;
        this.#db.prepare('DELETE FROM progress WHERE job = ?').run(job);
      }
      this.#db
        .prepare(
          'INSERT INTO lease (job, owner, expires_at) VALUES (?, ?, ?) ON CONFLICT (job) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at',
        )
        .run(job, owner, this.#now() + LEASE_TTL_MS);
      return true;
    }, 'immediate');
  }

  /**
   * Extends the lease and runs `action` while no other process can claim it.
   *
   * @param action - Synchronous, since it runs inside the lease transaction.
   * @throws {McpError} `lease_lost` when another process took the lease over.
   */
  withLease<T>(job: JobName, owner: string, action: () => T): T {
    return this.#db.transaction(() => {
      if (this.#lease(job)?.owner !== owner) {
        throw buildFailure('lease_lost', `Another process took over the ${job} job.`);
      }
      this.#db
        .prepare('UPDATE lease SET expires_at = ? WHERE job = ?')
        .run(this.#now() + LEASE_TTL_MS, job);
      return action();
    }, 'immediate');
  }

  /**
   * Gives the lease up when it is still this owner's, and clears the job's
   * progress. Once another process has the lease this does nothing.
   *
   * @param record - Writes how the job ended, in the same step.
   */
  releaseLease(job: JobName, owner: string, record?: () => void): void {
    this.#db.transaction(() => {
      if (this.#lease(job)?.owner !== owner) return;
      record?.();
      this.#db.prepare('DELETE FROM lease WHERE job = ?').run(job);
      this.#db.prepare('DELETE FROM progress WHERE job = ?').run(job);
    }, 'immediate');
  }

  /** When the running holder's lease lapses, or undefined when no process holds one. */
  leaseExpiry(job: JobName): number | undefined {
    const lease = this.#lease(job);
    return lease && this.#isHeld(lease) ? lease.expires_at : undefined;
  }

  #lease(job: JobName) {
    return this.#db.prepare<LeaseRow>('SELECT owner, expires_at FROM lease WHERE job = ?').get(job);
  }

  /** A holder that is alive when the clock is set back is covered again by its next renewal. */
  #isHeld({ expires_at }: LeaseRow): boolean {
    return isRecent(expires_at - LEASE_TTL_MS, LEASE_TTL_MS, this.#now());
  }

  // ── Progress ────────────────────────────────────────────────────────

  /** Records how far a build is. `startedAt` stays that of the attempt's first record. */
  recordProgress(job: JobName, progress: Omit<BuildProgress, 'updatedAt'>): void {
    this.#db
      .prepare(
        'INSERT INTO progress (job, phase, bytes_done, bytes_total, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (job) DO UPDATE SET phase = excluded.phase, bytes_done = excluded.bytes_done, bytes_total = excluded.bytes_total, started_at = excluded.started_at, updated_at = excluded.updated_at',
      )
      .run(
        job,
        progress.phase,
        progress.bytesDone,
        progress.bytesTotal ?? null,
        progress.startedAt,
        this.#now(),
      );
  }

  /** The running build's progress, or undefined when none has recorded any. */
  progress(job: JobName): BuildProgress | undefined {
    const row = this.#db.prepare<ProgressRow>('SELECT * FROM progress WHERE job = ?').get(job);
    if (!row || this.leaseExpiry(job) === undefined) return;
    return {
      phase: row.phase,
      bytesDone: row.bytes_done,
      ...(row.bytes_total !== null && { bytesTotal: row.bytes_total }),
      startedAt: row.started_at,
      updatedAt: row.updated_at,
    };
  }

  // ── Outcomes ────────────────────────────────────────────────────────

  job(job: JobName): JobRecord {
    const row = this.#db.prepare<JobRow>('SELECT * FROM job WHERE job = ?').get(job);
    if (!row) return { failures: 0 };
    const rejection = this.#db
      .prepare<Rejection>('SELECT etag, reason FROM rejection WHERE job = ?')
      .get(job);
    const now = this.#now();
    const isPast = (time: number | null): time is number => time !== null && time <= now;
    return {
      failures: row.failures,
      ...(row.last_error !== null && { lastError: row.last_error }),
      ...(isPast(row.last_success_at) && { lastSuccessAt: row.last_success_at }),
      // The next attempt was counted from the failure, so it is only as good as that time.
      ...(isPast(row.last_failure_at) &&
        row.next_attempt_at !== null && {
          lastFailureAt: row.last_failure_at,
          nextAttemptAt: row.next_attempt_at,
        }),
      ...(rejection && { rejection }),
    };
  }

  /** Records a check that ended well, whether or not anything had changed. */
  recordSuccess(job: JobName): void {
    this.#db.transaction(() => {
      this.#db
        .prepare(
          'INSERT INTO job (job, last_success_at) VALUES (?, ?) ON CONFLICT (job) DO UPDATE SET last_success_at = excluded.last_success_at, failures = 0, last_failure_at = NULL, next_attempt_at = NULL, last_error = NULL',
        )
        .run(job, this.#now());
      this.#db.prepare('DELETE FROM rejection WHERE job = ?').run(job);
    }, 'immediate');
  }

  /**
   * Records a failed attempt and schedules the next: 15 minutes, doubling to 6
   * hours.
   *
   * @param rejectedEtag - The export this attempt rejected, which is kept with
   *   `message` as its reason. Without one, an earlier rejection stays.
   */
  recordFailure(job: JobName, message: string, rejectedEtag?: string): void {
    this.#db.transaction(() => {
      const now = this.#now();
      const failures = this.job(job).failures + 1;
      const backoff = Math.min(FIRST_BACKOFF_MS * 2 ** (failures - 1), MAX_BACKOFF_MS);
      this.#db
        .prepare(
          'INSERT INTO job (job, failures, last_failure_at, next_attempt_at, last_error) VALUES (?, ?, ?, ?, ?) ON CONFLICT (job) DO UPDATE SET failures = excluded.failures, last_failure_at = excluded.last_failure_at, next_attempt_at = excluded.next_attempt_at, last_error = excluded.last_error',
        )
        .run(job, failures, now, now + backoff, message);
      if (rejectedEtag === undefined) return;
      this.#db
        .prepare(
          'INSERT INTO rejection (job, etag, reason) VALUES (?, ?, ?) ON CONFLICT (job) DO UPDATE SET etag = excluded.etag, reason = excluded.reason',
        )
        .run(job, rejectedEtag, message);
    }, 'immediate');
  }

  /**
   * Records an attempt whose process died without saying how it ended, as when
   * the machine was switched off, and frees its lease. The first such attempt is
   * due again at once; a build that dies every time backs off like any failure.
   * Does nothing while a lease is held, or when the death was already recorded.
   */
  recordAbandoned(job: JobName): void {
    this.#db.transaction(() => {
      const lease = this.#lease(job);
      if (!lease || lease.expires_at > this.#now()) return;
      this.#db.prepare('DELETE FROM lease WHERE job = ?').run(job);
      this.#db.prepare('DELETE FROM progress WHERE job = ?').run(job);
      const { failures, lastFailureAt = 0 } = this.job(job);
      if (lastFailureAt > lease.expires_at - LEASE_TTL_MS) return;
      this.recordFailure(job, `The last ${job} process stopped without finishing.`);
      if (failures > 0) return;
      this.#db.prepare('UPDATE job SET next_attempt_at = ? WHERE job = ?').run(this.#now(), job);
    }, 'immediate');
  }

  // ── Shrunken exports ────────────────────────────────────────────────

  /**
   * Notes an export that came out much smaller than the current generation, or
   * than the least a first build expects.
   *
   * @returns Whether enough different exports in a row have shown it to accept it.
   */
  recordShrink(etag: string): { accepted: boolean; seen: number } {
    return this.#db.transaction(() => {
      this.#db
        .prepare('INSERT INTO shrink (etag, seen_at) VALUES (?, ?) ON CONFLICT (etag) DO NOTHING')
        .run(etag, this.#now());
      const seen =
        this.#db.prepare<{ seen: number }>('SELECT count(*) AS seen FROM shrink').get()?.seen ?? 0;
      return { accepted: seen >= SHRINKS_TO_ACCEPT, seen };
    }, 'immediate');
  }

  /** Forgets earlier shrinks, once the host serves a normal export again or a small one is published. */
  clearShrinks(): void {
    this.#db.exec('DELETE FROM shrink');
  }
}

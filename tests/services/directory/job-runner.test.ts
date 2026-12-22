/**
 * @fileoverview Tests for one background job under its lease: what is recorded
 * for each way it can end, how long the lease holds, and what tells the work to
 * stop. The clock and the work are fake; `control.db` is real.
 * @module tests/services/directory/job-runner.test
 */

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildFailure } from '@/services/directory/build-errors.js';
import { ControlDb } from '@/services/directory/control-db.js';
import { type HeldLease, type JobOptions, runJob } from '@/services/directory/job-runner.js';
import { tempDir } from '../../fixtures/temp-dir.js';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const START = Date.UTC(2026, 11, 22, 6);

let control: ControlDb;
/** A second connection to `control.db`, as another process has. */
let other: ControlDb;
/** Stops the job from outside, as the end of the server does. */
let stop: AbortController;

beforeEach(async () => {
  const dir = tempDir();
  control = await ControlDb.open(dir, () => Date.now());
  other = await ControlDb.open(dir, () => Date.now());
  stop = new AbortController();
  vi.useFakeTimers({
    now: START,
    toFake: ['Date', 'clearInterval', 'clearTimeout', 'setInterval', 'setTimeout'],
  });
});

afterEach(() => {
  vi.useRealTimers();
  control.close();
  other.close();
});

const run = <T>(work: (lease: HeldLease) => Promise<T>, options: Partial<JobOptions> = {}) =>
  runJob(
    { control, deadlineMs: 30 * MINUTE, job: 'export', signal: stop.signal, ...options },
    work,
  );

/** Work that goes on until its signal ends it, as a stalled download does. */
const untilStopped = ({ signal }: HeldLease) =>
  new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

const failure = (reason: string) =>
  expect.objectContaining({ data: expect.objectContaining({ reason }) });

/** Nothing of the job is left: neither its lease, its progress, nor a timer. */
const expectNothingLeft = () => {
  expect(other.leaseExpiry('export')).toBeUndefined();
  expect(other.progress('export')).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
};

const showProgress = () =>
  control.recordProgress('export', { phase: 'loading', bytesDone: 7, startedAt: START });

describe('a job', () => {
  it('that works returns its result and is recorded as done when it ends', async () => {
    const result = await run(async () => {
      expect(other.leaseExpiry('export')).toBe(START + 2 * MINUTE);
      showProgress();
      vi.setSystemTime(START + MINUTE);
      return 'published';
    });
    expect(result).toBe('published');
    expect(other.job('export')).toEqual({ failures: 0, lastSuccessAt: START + MINUTE });
    expectNothingLeft();
  });

  it('that fails throws its own error and is recorded with why', async () => {
    const error = buildFailure('source_unreachable', 'ridb.recreation.gov answered 403.');
    await expect(
      run(async () => {
        showProgress();
        throw error;
      }),
    ).rejects.toBe(error);
    expect(other.job('export')).toEqual({
      failures: 1,
      lastError: 'ridb.recreation.gov answered 403.',
      lastFailureAt: START,
      nextAttemptAt: START + 15 * MINUTE,
    });
    expectNothingLeft();
  });

  it('that rejects an export has that export remembered', async () => {
    let etag: string | undefined;
    await expect(
      run(
        async () => {
          etag = '"day-2"'; // known only once the work is under way
          throw new Error('The export is too small.');
        },
        { rejectedEtag: () => etag },
      ),
    ).rejects.toThrow();
    expect(other.job('export').rejection).toEqual({
      etag: '"day-2"',
      reason: 'The export is too small.',
    });
  });

  it('leaves the other job’s lease and record alone', async () => {
    other.claimLease('sitemaps', 'other');
    other.recordFailure('sitemaps', 'The site is down.');
    const before = other.job('sitemaps');
    await run(async () => {});
    expect(other.job('sitemaps')).toEqual(before);
    expect(other.leaseExpiry('sitemaps')).toBe(START + 2 * MINUTE);
  });
});

describe('a job that is stopped from outside', () => {
  const reason = new Error('The server stopped.');

  it('ends with that reason, and nothing is recorded', async () => {
    const job = run(async (lease) => {
      showProgress();
      queueMicrotask(() => stop.abort(reason));
      return await untilStopped(lease);
    });
    await expect(job).rejects.toBe(reason);
    expect(other.job('export')).toEqual({ failures: 0 });
    expectNothingLeft();
  });

  it('is not recorded either when it fails while it cleans up', async () => {
    const job = run(async () => {
      stop.abort(reason);
      throw new Error('A file could not be closed.');
    });
    await expect(job).rejects.toThrow('A file could not be closed.');
    expect(other.job('export')).toEqual({ failures: 0 });
  });

  it('is recorded as done when the stop came too late to matter', async () => {
    const result = await run(async () => {
      stop.abort(reason);
      return 'published';
    });
    expect(result).toBe('published');
    expect(other.job('export')).toEqual({ failures: 0, lastSuccessAt: START });
  });

  it('before it began takes no lease', async () => {
    const work = vi.fn(async () => {});
    stop.abort(reason);
    await expect(run(work)).rejects.toBe(reason);
    expect(work).not.toHaveBeenCalled();
    expectNothingLeft();
  });
});

describe('a job another process is running', () => {
  it('isn’t begun, and stays that process’s', async () => {
    other.claimLease('export', 'other');
    other.recordProgress('export', { phase: 'downloading', bytesDone: 5, startedAt: START });
    const work = vi.fn(async () => {});
    await expect(run(work)).rejects.toEqual(failure('lease_held'));
    expect(work).not.toHaveBeenCalled();
    expect(control.job('export')).toEqual({ failures: 0 });
    expect(control.leaseExpiry('export')).toBe(START + 2 * MINUTE);
    expect(control.progress('export')?.bytesDone).toBe(5);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the lease of a running job', () => {
  it('is never free to take, however long the work is quiet', async () => {
    const job = run(untilStopped);
    const ended = expect(job).rejects.toThrow();
    for (let seconds = 0; seconds < 20 * 60; seconds += 10) {
      vi.advanceTimersByTime(10 * SECOND);
      expect(other.claimLease('export', 'other')).toBe(false);
      // A holder killed now would block the others for 105 seconds or more.
      expect(other.leaseExpiry('export')).toBeGreaterThanOrEqual(Date.now() + 105 * SECOND);
    }
    stop.abort();
    await ended;
    expect(other.claimLease('export', 'other')).toBe(true);
  });

  it('is there for every step the job publishes', async () => {
    await run(async (lease) => {
      vi.setSystemTime(START + 10 * MINUTE); // it lapsed while the machine slept, and nobody came
      expect(lease.publish(() => 'renamed')).toBe('renamed');
      expect(other.claimLease('export', 'other')).toBe(false);
      expect(lease.signal.aborted).toBe(false);
    });
    expect(other.job('export').failures).toBe(0);
  });

  /** The machine sleeps for two minutes, and the other process wakes first. */
  const loseLease = () => {
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    expect(other.claimLease('export', 'other')).toBe(true);
    other.recordFailure('export', 'What the other process had to say.');
  };

  it('is missed within 15 seconds once another process has it', async () => {
    const job = run(untilStopped);
    const ended = expect(job).rejects.toEqual(failure('lease_lost'));
    loseLease();
    const before = other.job('export');
    vi.advanceTimersByTime(15 * SECOND);
    await ended;
    expect(other.job('export')).toEqual(before);
    expect(other.leaseExpiry('export')).toBe(START + 4 * MINUTE);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is asked for before a step is published, which another process’s job then prevents', async () => {
    const publish = vi.fn();
    const job = run(async (lease) => {
      loseLease();
      lease.publish(publish);
    });
    await expect(job).rejects.toEqual(failure('lease_lost'));
    expect(publish).not.toHaveBeenCalled();
    expect(other.job('export').lastError).toBe('What the other process had to say.');
    expect(other.job('export').failures).toBe(1);
  });

  it('leaves the outcome to the process that took it, even when the work went well', async () => {
    const result = await run(async () => {
      loseLease();
      return 'unchanged';
    });
    expect(result).toBe('unchanged');
    expect(other.job('export').lastSuccessAt).toBeUndefined();
    expect(other.leaseExpiry('export')).toBe(START + 4 * MINUTE);
  });
});

describe('a job’s deadline', () => {
  it('ends it as a failure that says how long it had', async () => {
    const job = run(untilStopped, { deadlineMs: 20 * MINUTE });
    let isEnded = false;
    const ended = expect(job)
      .rejects.toEqual(failure('deadline_exceeded'))
      .then(() => {
        isEnded = true;
      });
    vi.advanceTimersByTime(20 * MINUTE - 1);
    await new Promise((resolve) => setImmediate(resolve));
    expect(isEnded).toBe(false);
    vi.advanceTimersByTime(1);
    await ended;
    expect(other.job('export')).toMatchObject({
      failures: 1,
      lastError: expect.stringContaining('20 minutes'),
      nextAttemptAt: START + 35 * MINUTE,
    });
    expectNothingLeft();
  });

  it('doesn’t follow a job that ended before it', async () => {
    let signal: AbortSignal | undefined;
    await run(async (lease) => {
      signal = lease.signal;
    });
    vi.advanceTimersByTime(60 * MINUTE);
    expect(signal?.aborted).toBe(false);
    expect(other.job('export').failures).toBe(0);
  });
});

describe('a record that can’t be written', () => {
  it('doesn’t keep a failed job’s timers going', async () => {
    const lone = await ControlDb.open(tempDir(), () => Date.now());
    onTestFinished(() => lone.close());
    await expect(
      run(
        async () => {
          lone.close();
          throw new Error('The disk is full.');
        },
        { control: lone },
      ),
    ).rejects.toThrow();
    expect(vi.getTimerCount()).toBe(0);
  });
});

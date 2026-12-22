/**
 * @fileoverview Tests for the leases, progress, and outcomes in `control.db`.
 * Each holder has its own connection to one real file; the clock is injected.
 * @module tests/services/directory/control-db.test
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ControlDb, nextDueAt } from '@/services/directory/control-db.js';
import { tempDir } from '../../fixtures/temp-dir.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 11, 22, 6);

let now: number;
let dir: string;
let first: ControlDb;
let second: ControlDb;

beforeEach(async () => {
  now = START;
  dir = tempDir();
  first = await ControlDb.open(dir, () => now);
  second = await ControlDb.open(dir, () => now);
});
afterEach(() => {
  first.close();
  second.close();
});

describe('leases', () => {
  it('go to one holder at a time, per job', () => {
    expect(first.claimLease('export', 'a')).toBe(true);
    expect(second.claimLease('export', 'b')).toBe(false);
    expect(second.claimLease('sitemaps', 'b')).toBe(true);
    expect(first.claimLease('export', 'a')).toBe(true);
    expect(second.leaseExpiry('export')).toBe(START + 2 * MINUTE);
  });

  it('are free again once released, and only their holder releases them', () => {
    first.claimLease('export', 'a');
    second.releaseLease('export', 'b');
    expect(second.claimLease('export', 'b')).toBe(false);
    first.releaseLease('export', 'a');
    expect(second.leaseExpiry('export')).toBeUndefined();
    expect(second.claimLease('export', 'b')).toBe(true);
  });

  it('lapse 2 minutes after the last renewal, so a killed build is replaced', () => {
    first.claimLease('export', 'a');
    now += MINUTE;
    first.withLease('export', 'a', () => {});
    now += 2 * MINUTE - 1;
    expect(second.claimLease('export', 'b')).toBe(false);
    now += 1;
    expect(second.leaseExpiry('export')).toBeUndefined();
    expect(second.claimLease('export', 'b')).toBe(true);
  });

  it('let a holder that overslept go on when nobody took over', () => {
    first.claimLease('export', 'a');
    now += HOUR;
    expect(first.withLease('export', 'a', () => 'published')).toBe('published');
    expect(second.claimLease('export', 'b')).toBe(false);
  });

  it('keep a holder that lost its lease from publishing, even after the other finished', () => {
    const publish = vi.fn();
    const lost = expect.objectContaining({ data: { reason: 'lease_lost' } });
    first.claimLease('export', 'a');
    now += 2 * MINUTE;
    second.claimLease('export', 'b');
    expect(() => first.withLease('export', 'a', publish)).toThrow(lost);
    second.releaseLease('export', 'b');
    expect(() => first.withLease('export', 'a', publish)).toThrow(lost);
    expect(publish).not.toHaveBeenCalled();
  });

  it('are not renewed when the action fails', () => {
    first.claimLease('export', 'a');
    now += MINUTE;
    const failure = new Error('disk full');
    expect(() =>
      first.withLease('export', 'a', () => {
        throw failure;
      }),
    ).toThrow(failure);
    expect(second.leaseExpiry('export')).toBe(START + 2 * MINUTE);
  });

  it('go to exactly one of three processes that claim together', async () => {
    const script = fileURLToPath(new URL('../../fixtures/lease-contender.ts', import.meta.url));
    const nextLine = async (child: ChildProcess) =>
      String((await once(child.stdout as NodeJS.ReadableStream, 'data'))[0]).trim();
    const children = ['x', 'y', 'z'].map((owner) =>
      spawn(process.execPath, [script, dir, owner], { stdio: ['pipe', 'pipe', 'inherit'] }),
    );
    try {
      expect(await Promise.all(children.map(nextLine))).toEqual(['ready', 'ready', 'ready']);
      const claims = children.map(nextLine);
      for (const child of children) child.stdin?.write('go');
      expect((await Promise.all(claims)).sort()).toEqual(['lost', 'lost', 'won']);
    } finally {
      for (const child of children) child.kill();
    }
  });
});

describe('progress', () => {
  const progress = {
    phase: 'downloading',
    bytesDone: 62,
    bytesTotal: 171,
    startedAt: START,
  } as const;

  it('is visible to other processes while the build holds its lease', () => {
    first.claimLease('export', 'a');
    expect(second.progress('export')).toBeUndefined();
    now += 1000;
    first.recordProgress('export', progress);
    expect(second.progress('export')).toEqual({ ...progress, updatedAt: START + 1000 });
    first.recordProgress('export', { phase: 'loading', bytesDone: 171, startedAt: START });
    expect(second.progress('export')).toEqual({
      phase: 'loading',
      bytesDone: 171,
      startedAt: START,
      updatedAt: START + 1000,
    });
  });

  it('ends with the lease, whether released or lapsed', () => {
    first.claimLease('export', 'a');
    first.recordProgress('export', progress);
    now += 2 * MINUTE;
    expect(second.progress('export')).toBeUndefined();
    first.claimLease('export', 'a');
    first.releaseLease('export', 'a');
    second.claimLease('export', 'b');
    expect(second.progress('export')).toBeUndefined();
  });

  it('of a killed build is not shown as the next build’s', () => {
    first.claimLease('export', 'a');
    first.recordProgress('export', progress);
    now += 2 * MINUTE;
    second.claimLease('export', 'b');
    expect(second.progress('export')).toBeUndefined();
  });
});

describe('outcomes', () => {
  it('make a job that never ran due at once', () => {
    expect(first.job('export')).toEqual({ failures: 0 });
    expect(nextDueAt(first.job('export'))).toBe(0);
  });

  it('make a job due 24 hours after a success', () => {
    first.recordSuccess('export');
    expect(second.job('export')).toEqual({ failures: 0, lastSuccessAt: START });
    expect(nextDueAt(second.job('export'))).toBe(START + 24 * HOUR);
    expect(nextDueAt(second.job('sitemaps'))).toBe(0);
  });

  it('back off from 15 minutes, doubling to 6 hours, and stay there', () => {
    const waits = Array.from({ length: 8 }, () => {
      first.recordFailure('export', 'offline');
      return (nextDueAt(first.job('export')) - now) / MINUTE;
    });
    expect(waits).toEqual([15, 30, 60, 120, 240, 360, 360, 360]);
  });

  it('keep the last success beside a failure, and forget failures at the next success', () => {
    first.recordSuccess('export');
    now += 24 * HOUR;
    first.recordFailure('export', 'The export has no Zone column.', '"bad"');
    expect(first.job('export')).toEqual({
      failures: 1,
      lastError: 'The export has no Zone column.',
      lastFailureAt: now,
      lastSuccessAt: START,
      nextAttemptAt: now + 15 * MINUTE,
      rejection: { etag: '"bad"', reason: 'The export has no Zone column.' },
    });
    first.recordSuccess('export');
    expect(first.job('export')).toEqual({ failures: 0, lastSuccessAt: now });
  });

  it('keep a rejected export with its own reason through failures of another kind', () => {
    first.recordFailure('export', 'The export has no Zone column.', '"bad"');
    first.recordFailure('export', 'The export host answered 403.');
    first.recordSuccess('sitemaps');
    expect(second.job('export')).toMatchObject({
      failures: 2,
      lastError: 'The export host answered 403.',
      rejection: { etag: '"bad"', reason: 'The export has no Zone column.' },
    });
    first.recordFailure('export', 'The export has no Tours.', '"worse"');
    expect(second.job('export').rejection).toEqual({
      etag: '"worse"',
      reason: 'The export has no Tours.',
    });
  });
});

describe('an attempt whose process died', () => {
  it('is due at once the first time, then backs off, and frees its lease', () => {
    first.claimLease('export', 'killed');
    first.recordAbandoned('export');
    expect(first.job('export').failures).toBe(0); // it may still be running
    now += 2 * MINUTE;
    first.recordAbandoned('export');
    expect(first.job('export')).toEqual({
      failures: 1,
      lastError: 'The last export process stopped without finishing.',
      lastFailureAt: now,
      nextAttemptAt: now,
    });
    first.recordAbandoned('export');
    expect(first.job('export').failures).toBe(1);
    first.claimLease('export', 'killed too');
    now += 2 * MINUTE;
    first.recordAbandoned('export');
    expect(first.job('export')).toMatchObject({
      failures: 2,
      nextAttemptAt: now + 30 * MINUTE,
    });
  });

  it('isn’t counted again when its server recorded the crash', () => {
    first.claimLease('export', 'killed');
    now += 1_000;
    first.recordFailure('export', 'The export process ended unexpectedly (SIGKILL).');
    now += 2 * MINUTE;
    first.recordAbandoned('export');
    expect(first.job('export')).toMatchObject({
      failures: 1,
      lastError: 'The export process ended unexpectedly (SIGKILL).',
    });
    expect(first.claimLease('export', 'next')).toBe(true);
  });
});

describe('a time recorded while the clock ran ahead', () => {
  /** Runs `record` a year from now, then sets the clock right. */
  const ahead = (record: () => void) => {
    now = START + 365 * 24 * HOUR;
    record();
    now = START;
  };

  it('keeps no lease from being taken', () => {
    ahead(() => first.claimLease('export', 'a'));
    expect(second.leaseExpiry('export')).toBeUndefined();
    expect(second.claimLease('export', 'b')).toBe(true);
    expect(first.claimLease('export', 'a')).toBe(false);
  });

  it('costs a running holder nothing once it has renewed its lease', () => {
    ahead(() => first.claimLease('export', 'a'));
    first.withLease('export', 'a', () => {});
    expect(second.leaseExpiry('export')).toBe(START + 2 * MINUTE);
    expect(second.claimLease('export', 'b')).toBe(false);
  });

  it('puts no job off after a success', () => {
    ahead(() => first.recordSuccess('export'));
    expect(first.job('export')).toEqual({ failures: 0 });
    expect(nextDueAt(first.job('export'))).toBe(0);
    first.recordSuccess('export');
    expect(nextDueAt(first.job('export'))).toBe(START + 24 * HOUR);
  });

  it('puts no job off after a failure, whose reason and count stay', () => {
    ahead(() => first.recordFailure('export', 'offline'));
    expect(first.job('export')).toEqual({ failures: 1, lastError: 'offline' });
    expect(nextDueAt(first.job('export'))).toBe(0);
    first.recordFailure('export', 'offline');
    expect(nextDueAt(first.job('export'))).toBe(START + 30 * MINUTE);
  });

  it('is one after now, not now itself', () => {
    first.recordSuccess('export');
    first.claimLease('export', 'a');
    expect(first.job('export').lastSuccessAt).toBe(START);
    expect(second.claimLease('export', 'b')).toBe(false);
    now -= 1;
    expect(first.job('export')).toEqual({ failures: 0 });
    expect(second.claimLease('export', 'b')).toBe(true);
  });
});

describe('shrunken exports', () => {
  it('are accepted at the seventh different one in a row', () => {
    const seen = Array.from({ length: 7 }, (_, day) => first.recordShrink(`"day-${day}"`));
    expect(seen.map(({ accepted }) => accepted)).toEqual([
      ...Array.from({ length: 6 }, () => false),
      true,
    ]);
  });

  it('count one export once and start over after a normal one', () => {
    first.recordShrink('"day-1"');
    expect(second.recordShrink('"day-1"')).toEqual({ accepted: false, seen: 1 });
    first.clearShrinks();
    expect(first.recordShrink('"day-2"')).toEqual({ accepted: false, seen: 1 });
  });
});

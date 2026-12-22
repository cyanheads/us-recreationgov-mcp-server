/**
 * @fileoverview Tests that a job another process took over keeps that process's
 * outcome, whatever the child that lost it does next: the child's exit code and
 * what the scheduler makes of it. The host, the clock, and the child process are
 * fake; the builder, `control.db`, and the folder are real.
 * @module tests/services/directory/job-takeover.test
 */

import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runBuild } from '@/cli/_run-build.js';
import { ControlDb } from '@/services/directory/control-db.js';
import { startScheduler, stopScheduler } from '@/services/directory/refresh-scheduler.js';
import { BuildBench, DAY, MINUTE, START } from '../../fixtures/build-bench.js';
import { tempDir } from '../../fixtures/temp-dir.js';

const FORBIDDEN = 403;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the server’s child process', () => {
  it('leaves quietly when another process took over before it failed', async () => {
    vi.useFakeTimers({ now: START + DAY, toFake: ['Date'] });
    const bench = await BuildBench.openBuilt({
      intercept: (_request, index) => {
        if (index !== 5) return;
        // The machine slept, the other process woke first, and the connection is dead.
        vi.setSystemTime(Date.now() + 2 * MINUTE);
        expect(other.claimLease('export', 'other')).toBe(true);
        return new Response(null, { status: FORBIDDEN });
      },
    });
    const other = await ControlDb.open(bench.dir);
    bench.publish('"day-2"');
    vi.stubGlobal('fetch', bench.host.deps.fetch);
    vi.stubEnv('RECREATION_MIRROR_DIR', bench.mirrorDir);
    vi.stubEnv('LOGS_DIR', tempDir()); // the framework writes its log files there
    // Signals and the channel belong to the test runner here.
    vi.spyOn(process, 'once').mockReturnValue(process);
    if (process.channel?.unref) vi.spyOn(process.channel, 'unref').mockReturnValue(undefined);

    try {
      expect(await runBuild(['--scheduled', 'export'], { minimumRows: {} })).toBe(0);
      expect(bench.host.requests).toHaveLength(6);
      expect(other.job('export')).toEqual({ failures: 0, lastSuccessAt: START });

      // With nobody else on the job, the same failure is this run's.
      other.releaseLease('export', 'other');
      vi.stubGlobal('fetch', async () => new Response(null, { status: FORBIDDEN }));
      expect(await runBuild(['--scheduled', 'export'], { minimumRows: {} })).toBe(1);
      expect(other.job('export').failures).toBe(1);
    } finally {
      other.close();
    }
  });
});

describe('the scheduler, when its child ends with an error', () => {
  /** A child process that does nothing until the test ends it. */
  class FakeChild extends EventEmitter {
    exitCode: number | null = null;
    readonly signalCode = null;
    end(exitCode: number): void {
      this.exitCode = exitCode;
      this.emit('exit', exitCode, null);
    }
    kill(): void {
      this.end(143);
    }
    unref(): void {}
  }

  /** Runs one scheduled export that ends with code 1, after `meanwhile`. */
  const runFailingChild = async (meanwhile: (bench: BuildBench) => void) => {
    const bench = await BuildBench.openBuilt();
    bench.now += DAY;
    const children = new Map<string, FakeChild>();
    await startScheduler('http', {
      autoBuild: true,
      entry: 'build-directory.js',
      log: bench.log,
      mirrorDir: bench.mirrorDir,
      now: () => bench.now,
      spawn: (_command, args) => {
        const child = new FakeChild();
        children.set(args.at(-1) ?? '', child);
        return child as unknown as ChildProcess;
      },
    });
    bench.now += MINUTE;
    meanwhile(bench);
    children.get('export')?.end(1);
    await stopScheduler();
    return bench.control.job('export');
  };

  it('records it when nobody recorded an outcome', async () => {
    expect(await runFailingChild(() => {})).toMatchObject({
      failures: 1,
      lastError: 'The export process ended unexpectedly (exit code 1).',
    });
  });

  it('leaves the outcome another process has recorded since', async () => {
    const job = await runFailingChild(({ control }) => control.recordSuccess('export'));
    expect(job).toEqual({ failures: 0, lastSuccessAt: START + DAY + MINUTE });
  });
});

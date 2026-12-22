/**
 * @fileoverview A mirror folder with everything a build takes from outside: the
 * fake export host, a clock the test moves, and a log it reads. The builder, its
 * database, and the folder are real.
 *
 * ```ts
 * const bench = await BuildBench.openBuilt();
 * bench.publish('"day-2"', { Facilities: 11 });
 * bench.now += DAY;
 * expect((await bench.build()).outcome).toBe('published');
 * ```
 * @module tests/fixtures/build-bench
 */

import { cpSync, mkdirSync, readdirSync } from 'node:fs';
import { onTestFinished, vi } from 'vitest';
import { ControlDb } from '@/services/directory/control-db.js';
import {
  type CurrentGeneration,
  readCurrent,
  versionDir,
} from '@/services/directory/current-files.js';
import {
  type BuildOptions,
  type BuildResult,
  buildDirectory,
} from '@/services/directory/directory-builder.js';
import type { ExportTable } from '@/services/directory/export-tables.js';
import { EXPORT_URL } from '@/services/directory/export-zip.js';
import type { DirectoryLog } from '@/services/directory/log.js';
import { fixtureZip, smallMembers } from './export-fixture.js';
import { type ExportHostOptions, FakeExportHost } from './export-host.js';
import { tempDir } from './temp-dir.js';

/**
 * On Bun the builder asks for a full garbage collection before each member. For
 * members this small that is most of a build's time and changes no result, so it
 * is left out here. Builds in a child process keep it.
 */
const { Bun } = globalThis as { Bun?: { gc: (force: boolean) => void } };
if (Bun) vi.spyOn(Bun, 'gc').mockImplementation(() => {});

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** The morning after the fixture's export. */
export const START = Date.UTC(2026, 11, 22, 6);

export interface LogLine {
  details: Record<string, unknown> | undefined;
  level: Parameters<DirectoryLog>[0];
  message: string;
}

/** A mirror folder that holds the finished small export, built once per test file and then copied. */
let finished: Promise<string> | undefined;

async function buildFinished(): Promise<string> {
  const mirrorDir = tempDir();
  const bench = await BuildBench.open({ mirrorDir });
  await bench.build();
  bench.control.close(); // moves its last writes out of the write-ahead log, so a copy has them
  return mirrorDir;
}

/** The small export with other row counts, packed. */
export const smallZip = (rows?: Partial<Record<ExportTable, number>>): Buffer =>
  fixtureZip(smallMembers(rows));

export interface BenchOptions extends ExportHostOptions {
  /** What the host serves at first; the small export by default. */
  archive?: Buffer;
  /** An existing mirror folder; a new one by default. */
  mirrorDir?: string;
}

export class BuildBench {
  readonly control: ControlDb;
  /** This schema version's folder. */
  readonly dir: string;
  readonly host: FakeExportHost;
  readonly logged: LogLine[] = [];
  readonly mirrorDir: string;
  /** Epoch milliseconds, for the builder and `control.db` alike. */
  now = START;

  private constructor(mirrorDir: string, host: FakeExportHost, control: ControlDb) {
    this.mirrorDir = mirrorDir;
    this.dir = versionDir(mirrorDir);
    this.host = host;
    this.control = control;
  }

  /** Opens a bench for the running test, which closes it. */
  static async open(options: BenchOptions = {}): Promise<BuildBench> {
    const { archive = smallZip(), mirrorDir = tempDir(), ...hostOptions } = options;
    const dir = versionDir(mirrorDir);
    mkdirSync(dir, { recursive: true });
    const clock = { read: () => START };
    const control = await ControlDb.open(dir, () => clock.read());
    const bench = new BuildBench(mirrorDir, new FakeExportHost(archive, hostOptions), control);
    clock.read = () => bench.now;
    onTestFinished(() => control.close());
    return bench;
  }

  /** Opens a bench whose first build, of the small export at {@link START}, is done. */
  static async openBuilt(options: ExportHostOptions = {}): Promise<BuildBench> {
    finished ??= buildFinished();
    const mirrorDir = tempDir();
    cpSync(await finished, mirrorDir, { recursive: true });
    return await BuildBench.open({ ...options, mirrorDir });
  }

  readonly log: DirectoryLog = (level, message, details) => {
    this.logged.push({ level, message, details });
  };

  /** Replaces the export with a small one, as the daily run does. */
  publish(etag: string, rows?: Partial<Record<ExportTable, number>>): void {
    this.host.publish(smallZip(rows), etag);
  }

  /** Runs one build. A first one may be as small as the fixture. */
  build(options: Partial<BuildOptions> = {}): Promise<BuildResult> {
    return buildDirectory(
      { ...this.host.deps, log: this.log, now: () => this.now },
      {
        acceptShrink: false,
        control: this.control,
        deadlineMs: 30 * MINUTE,
        exportUrl: EXPORT_URL,
        minimumRows: {},
        mirrorDir: this.mirrorDir,
        signal: new AbortController().signal,
        ...options,
      },
    );
  }

  /** What the version folder holds, `control.db` left out. */
  files(): string[] {
    return readdirSync(this.dir)
      .filter((name) => !name.startsWith('control.db'))
      .sort();
  }

  current(): Promise<CurrentGeneration | undefined> {
    return readCurrent(this.dir);
  }

  /** Requests for the export's content since `from`, the HEAD requests left out. */
  downloads(from = 0): number {
    return this.host.requests.slice(from).filter(({ method }) => method === 'GET').length;
  }

  /** A second connection to `control.db`, as another process has. */
  async otherProcess(): Promise<ControlDb> {
    const control = await ControlDb.open(this.dir, () => this.now);
    onTestFinished(() => control.close());
    return control;
  }
}

/**
 * @fileoverview Builds a directory generation from the RIDB daily export and
 * publishes it. The new file is written beside the current one and takes its
 * place in one step, so readers never see a partial directory and a failed
 * build leaves the last one serving.
 * @module services/directory/directory-builder
 */

import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, renameSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import { openSqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import type { VehiclePermit } from '../history/booking-history.js';
import { buildFailure, exportRejected, hasReason } from './build-errors.js';
import type { ControlDb } from './control-db.js';
import {
  type CurrentGeneration,
  currentFile,
  isBuildLeftover,
  isGenerationFile,
  isOwnFile,
  isVersionDir,
  syncFile,
  versionDir,
  writeCurrent,
} from './current-files.js';
import { EXPORT_TABLE_NAMES, type ExportTable, memberName } from './export-tables.js';
import { type ExportHead, headExport, RemoteExport, type ZipEntry } from './export-zip.js';
import { findGeneration } from './generation.js';
import type { HttpDeps } from './http-client.js';
import { type HeldLease, runJob } from './job-runner.js';
import { type LoadResult, loadDirectory, writeMeta } from './loader.js';
import { type DirectoryLog, describeFailure } from './log.js';
import { SCHEMA_VERSION } from './schema.js';
import { loadStateLocator } from './state-locator.js';
import type { BuildPhase, MemberRowCounts } from './types.js';

/** How often an export replaced mid-read is started over before the build gives up. */
const MAX_RESTARTS = 2;
/**
 * How long a replaced generation stays at least. A request takes seconds and the
 * next one opens the new file, so by then no process is reading the old one.
 */
const REPLACED_GRACE_MS = 60 * 60 * 1000;
/** Another schema version's folder goes this long after its last new generation. */
const OLD_VERSION_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const PROGRESS_INTERVAL_MS = 1_000;

/** Fewest rows a first build accepts, when there is no earlier generation to compare with. */
export const MINIMUM_ROWS: Readonly<Partial<Record<ExportTable, number>>> = {
  Facilities: 10_000,
  Campsites: 80_000,
  CampsiteAttributes: 1_500_000,
};

/**
 * Tables whose shrinking marks a broken export. The rest hold too few rows for a
 * share to mean much, so only losing every row does.
 */
const CORE_TABLES: ReadonlySet<ExportTable> = new Set([
  'OrgEntities',
  'RecAreas',
  'FacilityAddresses',
  'Facilities',
  'RecAreaFacilities',
  'EntityActivities',
  'Links',
  'PermitEntrances',
  'Tours',
  'CampsiteAttributes',
  'PermittedEquipment',
  'Campsites',
]);
const MAX_SHRINK = 0.2;
/**
 * About four times what the tables came to on 2026-12-21, so years of growth
 * fit, and a directory built from it still fits on a small volume.
 */
const MAX_EXPORT_BYTES = 700_000_000;
const HOW_TO_ACCEPT = 'If that is right, run us-recreationgov-build --accept-shrink.';

/** What a build needs from outside. */
export interface BuildDeps extends HttpDeps {
  log: DirectoryLog;
  now: () => number;
}

export interface BuildOptions {
  /** Take an export the size checks would reject. */
  acceptShrink: boolean;
  control: ControlDb;
  deadlineMs: number;
  exportUrl: string;
  /** Load the packaged supplement only when writing a new generation. */
  getVehiclePermits?: () => readonly VehiclePermit[];
  /** Replaces {@link MINIMUM_ROWS}, for exports smaller than the real one. */
  minimumRows?: Readonly<Partial<Record<ExportTable, number>>>;
  mirrorDir: string;
  signal: AbortSignal;
}

export interface BuildResult {
  generation: CurrentGeneration;
  outcome: 'published' | 'unchanged';
}

/**
 * Checks the export and, when it changed, builds and publishes a new
 * generation. The outcome is recorded in `control.db`; an abort through
 * `options.signal` is not, since nothing failed.
 *
 * @throws {McpError} `lease_held` when another process is building, or the
 *   reason the build failed.
 */
export function buildDirectory(deps: BuildDeps, options: BuildOptions): Promise<BuildResult> {
  let build: DirectoryBuild | undefined;
  const rejectedEtag = () => build?.rejectedEtag;
  return runJob({ ...options, job: 'export', rejectedEtag }, (lease) => {
    build = new DirectoryBuild(deps, options, lease);
    return build.run();
  });
}

class DirectoryBuild {
  /** ETag of the export this run downloaded and rejected. */
  rejectedEtag: string | undefined;
  readonly #deps: BuildDeps;
  readonly #dir: string;
  readonly #lease: HeldLease;
  readonly #options: BuildOptions;

  constructor(deps: BuildDeps, options: BuildOptions, lease: HeldLease) {
    this.#deps = deps;
    this.#options = options;
    this.#lease = lease;
    this.#dir = versionDir(options.mirrorDir);
  }

  async run(): Promise<BuildResult> {
    const { acceptShrink, control, exportUrl } = this.#options;
    const current = await findGeneration(this.#dir);
    this.#cleanUp(current);
    await this.#removeOldVersions();
    const { rejection } = control.job('export');
    for (let restarts = 0; ; restarts++) {
      const head = await headExport(this.#deps, exportUrl, current?.etag, this.#lease.signal);
      if (head === 'unchanged') {
        control.clearShrinks();
        return { outcome: 'unchanged', generation: current as CurrentGeneration };
      }
      if (head.etag === rejection?.etag && !acceptShrink) {
        // Downloading it again would only fail the same check again.
        throw buildFailure(
          'export_rejected',
          `The export has not changed since it was rejected: ${rejection.reason}`,
        );
      }
      try {
        return { outcome: 'published', generation: await this.#build(head, current) };
      } catch (error) {
        if (hasReason(error, 'export_rejected')) this.rejectedEtag = head.etag;
        if (restarts === MAX_RESTARTS || !hasReason(error, 'export_changed')) throw error;
        this.#deps.log('notice', 'The export was replaced during the download; starting over.');
      }
    }
  }

  // ── One attempt ─────────────────────────────────────────────────────

  async #build(
    head: ExportHead,
    current: CurrentGeneration | undefined,
  ): Promise<CurrentGeneration> {
    const { control, exportUrl } = this.#options;
    const { signal } = this.#lease;
    const file = generationFile(head.etag);
    const partial = join(this.#dir, `${file}.partial-${randomUUID()}`);
    try {
      const remote = await RemoteExport.open(this.#deps, exportUrl, head, signal);
      const members = findMembers(remote);
      const progress = new ProgressRecorder(control, this.#deps.now, members);
      const megabytes = Math.round(progress.bytesTotal / 1e6);
      this.#deps.log(
        'notice',
        `Downloading ${megabytes} MB of the Recreation.gov export of ${head.exportDate} into ${this.#dir}.`,
      );

      const db = await openSqliteHandle(partial);
      let loaded: LoadResult;
      try {
        // One writer and a file that is thrown away on failure: durability comes from `syncFile` below.
        db.exec('PRAGMA synchronous = OFF');
        db.prepare('PRAGMA journal_mode = MEMORY').get();
        // macOS's SQLite, which Bun uses, otherwise holds 80 MB of written pages before it saves any.
        db.exec('PRAGMA cache_spill = 2000');
        const read = (table: ExportTable) =>
          progress.count(remote.read(members.get(table) as ZipEntry, signal));
        loaded = await loadDirectory(read, db, loadStateLocator(), {
          vehiclePermits: this.#options.getVehiclePermits?.() ?? [],
          onPhase: (phase) => progress.enter(phase),
          pause: async () => {
            await new Promise((resolve) => setImmediate(resolve));
            signal.throwIfAborted();
          },
          warn: (message, details) => this.#deps.log('warning', message, details),
        });
        this.#checkSize(loaded.memberRows, current, head.etag);
        writeMeta(db, { counts: loaded.counts, etag: head.etag, exportDate: head.exportDate });
        const verdict = db.prepare<{ quick_check: string }>('PRAGMA quick_check').get();
        if (verdict?.quick_check !== 'ok') {
          throw buildFailure('index_corrupt', 'The finished directory failed its integrity check.');
        }
        // Readers open the file on read-only mounts, where a WAL file doesn't open on Node.
        db.prepare('PRAGMA journal_mode = DELETE').get();
      } finally {
        db.close();
      }
      syncFile(partial);
      const generation: CurrentGeneration = {
        schemaVersion: SCHEMA_VERSION,
        file,
        etag: head.etag,
        exportDate: head.exportDate,
        builtAt: new Date(this.#deps.now()).toISOString(),
        ...loaded,
      };
      signal.throwIfAborted();
      this.#lease.publish(() => {
        renameSync(partial, join(this.#dir, file));
        writeCurrent(this.#dir, generation);
      });
      // Published means that a reader finds it, not only that it was written.
      if ((await findGeneration(this.#dir))?.etag !== head.etag) {
        throw buildFailure('index_corrupt', 'The finished directory can’t be opened by its name.');
      }
      control.clearShrinks();
      return generation;
    } catch (error) {
      for (const suffix of ['', '-journal', '-shm', '-wal']) {
        rmSync(`${partial}${suffix}`, { force: true });
      }
      throw error;
    }
  }

  /**
   * Refuses an export far smaller than expected, which so far has meant a
   * truncated one, until enough in a row have been too small for it to be real.
   * The count of an export accepted that way stays until it is published, since
   * publishing can still fail.
   */
  #checkSize(rows: MemberRowCounts, current: CurrentGeneration | undefined, etag: string): void {
    const { acceptShrink, control, minimumRows = MINIMUM_ROWS } = this.#options;
    if (acceptShrink) return;
    const rejection = current ? findShrink(rows, current.memberRows) : findGap(rows, minimumRows);
    if (!rejection) {
      control.clearShrinks();
      return;
    }
    const { accepted, seen } = control.recordShrink(etag);
    if (!accepted) throw rejection;
    this.#deps.log('warning', `Accepting a smaller export after ${seen} in a row.`);
  }

  // ── Leftovers ───────────────────────────────────────────────────────

  /**
   * Deletes what killed builds left behind, and generations replaced a while
   * ago. With no current one, whatever is there may still be open elsewhere, so
   * it waits for the build after this.
   */
  #cleanUp(current: CurrentGeneration | undefined): void {
    const now = this.#deps.now();
    const isSettled = current && now - Date.parse(current.builtAt) >= REPLACED_GRACE_MS;
    for (const name of readdirSync(this.#dir)) {
      const isReplaced = isSettled && isGenerationFile(name) && name !== current.file;
      if (!isBuildLeftover(name) && !isReplaced) continue;
      const path = join(this.#dir, name);
      try {
        rmSync(path, { force: true });
      } catch (error) {
        this.#logKept(path, error);
      }
    }
  }

  /**
   * Deletes what this server wrote for another schema version once nothing has
   * been published there for a while, and the folder when that leaves it empty.
   * The mirror directory may be one the operator also uses for something else.
   */
  async #removeOldVersions(): Promise<void> {
    const { mirrorDir } = this.#options;
    for (const entry of readdirSync(mirrorDir, { withFileTypes: true })) {
      const folder = join(mirrorDir, entry.name);
      if (!entry.isDirectory() || !/^v\d+$/.test(entry.name) || folder === this.#dir) continue;
      const pointer = currentFile(folder);
      try {
        const publishedAt = statSync(pointer, { throwIfNoEntry: false })?.mtimeMs;
        if (publishedAt === undefined) continue;
        if (this.#deps.now() - publishedAt <= OLD_VERSION_AGE_MS) continue;
        if (!(await isVersionDir(folder))) continue;
        for (const name of readdirSync(folder)) {
          if (isOwnFile(name) && join(folder, name) !== pointer) rmSync(join(folder, name));
        }
        // Last, so that a folder with a file that couldn't be deleted is recognized next time.
        rmSync(pointer);
        rmdirSync(folder);
      } catch (error) {
        this.#logKept(folder, error);
      }
    }
  }

  /** Something else is in the folder, or a reader has a file open on Windows. The next build tries again. */
  #logKept(path: string, error: unknown): void {
    this.#deps.log('debug', 'A leftover could not be deleted.', {
      path,
      reason: describeFailure(error),
    });
  }
}

/**
 * The name for an export's directory: the start of its ETag, or of the ETag's
 * hash when it holds nothing a file name can.
 */
function generationFile(etag: string): string {
  const tag = etag.replace(/[^\w-]/g, '') || createHash('sha256').update(etag).digest('hex');
  return `directory-${tag.slice(0, 8)}.db`;
}

/** The rejection for the first core table that lost more than {@link MAX_SHRINK} of its rows, or other table that lost all. */
function findShrink(rows: MemberRowCounts, before: MemberRowCounts): McpError | undefined {
  for (const table of EXPORT_TABLE_NAMES) {
    const count = rows[table] ?? 0;
    const previous = before[table] ?? 0;
    const least = CORE_TABLES.has(table) ? previous * (1 - MAX_SHRINK) : Math.min(previous, 1);
    if (count >= least) continue;
    return exportRejected(
      'shrunk',
      `The export holds ${count} rows of ${table}, down from ${previous}. ${HOW_TO_ACCEPT}`,
    );
  }
  return;
}

/** The rejection for the first table with fewer rows than a first build expects, which is at least one. */
function findGap(
  rows: MemberRowCounts,
  minimumRows: Readonly<Partial<Record<ExportTable, number>>>,
): McpError | undefined {
  for (const table of EXPORT_TABLE_NAMES) {
    const count = rows[table] ?? 0;
    const minimum = minimumRows[table] ?? 1;
    if (count >= minimum) continue;
    return exportRejected(
      'too_small',
      `The export holds ${count} rows of ${table}, and a complete one has at least ${minimum}. ${HOW_TO_ACCEPT}`,
    );
  }
  return;
}

/** The members a build reads. Rejects an export that lacks one, or in which they are far too large. */
function findMembers(remote: RemoteExport): Map<ExportTable, ZipEntry> {
  const members = new Map(
    EXPORT_TABLE_NAMES.map((table) => {
      const entry = remote.find(memberName(table));
      if (!entry) {
        throw exportRejected('missing_member', `The export has no ${memberName(table)}.`);
      }
      return [table, entry];
    }),
  );
  const bytes = [...members.values()].reduce((sum, entry) => sum + remote.bytesToRead(entry), 0);
  if (bytes > MAX_EXPORT_BYTES) {
    throw exportRejected(
      'too_large',
      `The tables to read come to ${Math.ceil(bytes / 1e6)} MB, and this server reads at most ${MAX_EXPORT_BYTES / 1e6}. The export of 2026-12-21 held 171.`,
    );
  }
  return members;
}

/** Writes how far the build is to `control.db`, at most once a second. */
class ProgressRecorder {
  readonly bytesTotal: number;
  readonly #control: ControlDb;
  readonly #now: () => number;
  readonly #startedAt: number;
  #bytesDone = 0;
  #phase: BuildPhase = 'downloading';
  #recordedAt = 0;

  constructor(control: ControlDb, now: () => number, members: Map<ExportTable, ZipEntry>) {
    this.#control = control;
    this.#now = now;
    this.#startedAt = now();
    this.bytesTotal = [...members.values()].reduce((sum, { size }) => sum + size, 0);
    this.#record();
  }

  enter(phase: BuildPhase): void {
    this.#phase = phase;
    this.#record();
  }

  /** Passes a member's chunks through, counting them. */
  async *count(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
    collectGarbage();
    for await (const chunk of chunks) {
      this.#bytesDone += chunk.length;
      if (this.#now() - this.#recordedAt >= PROGRESS_INTERVAL_MS) this.#record();
      yield chunk;
    }
  }

  #record(): void {
    this.#recordedAt = this.#now();
    this.#control.recordProgress('export', {
      phase: this.#phase,
      bytesDone: this.#bytesDone,
      bytesTotal: this.bytesTotal,
      startedAt: this.#startedAt,
    });
  }
}

/**
 * Frees what the last member left behind before the next one allocates. Bun lets
 * its heap grow well past what is live; Node doesn't need the nudge.
 */
function collectGarbage(): void {
  (globalThis as { Bun?: { gc: (force: boolean) => void } }).Bun?.gc(true);
}

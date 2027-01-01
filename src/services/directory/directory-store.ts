/**
 * @fileoverview The reading side of the directory: hands requests the current
 * generation, notices when a build in any process replaces it, and says why
 * there is none. It never writes a generation.
 * @module services/directory/directory-store
 */

import {
  configurationError,
  type McpError,
  serviceUnavailable,
} from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '@/config/server-config.js';
import { type BuildProgress, ControlDb, type JobRecord } from './control-db.js';
import {
  type CurrentGeneration,
  currentFile,
  fileVersion,
  listedFile,
  readListed,
  versionDir,
} from './current-files.js';
import { answersReads, openGeneration } from './generation.js';
import { ListedIndex } from './listed-index.js';
import { type DirectoryLog, describeFailure, frameworkLog } from './log.js';
import type { ReadHandle } from './read-only-handle.js';
import { isRecent } from './recorded-time.js';
import { readSiteColumns } from './site-columns.js';
import type { BuildStatus, ListedKind, ListedState, SiteColumns } from './types.js';

/** Time a server is given to load and index after the last byte. */
const LOADING_SECONDS = 15;
const INDEXING_SECONDS = 10;
/** Assumed for the download until its rate is known. */
const DOWNLOAD_SECONDS = 30;
const MIN_RETRY_SECONDS = 5;

/** Time between two tries to open a published file, while an earlier one still answers. */
const REOPEN_INTERVAL_MS = 60_000;

/** What the store needs from its surroundings; every member has a default. */
export interface StoreOptions {
  autoBuild: boolean;
  log: DirectoryLog;
  mirrorDir: string;
  now: () => number;
}

/**
 * One generation, borrowed for the length of a request. Take it with `using`:
 * the file of a generation that has been replaced is closed when the last
 * request holding it lets go.
 */
export interface Directory extends Disposable {
  /** Date of the export, YYYY-MM-DD. */
  readonly dataAsOf: string;
  readonly handle: ReadHandle;
  /** Whether a record has a page, by the page lists as they were when this was handed out. */
  listed: (kind: ListedKind, id: string) => ListedState;
  /** The columns site filters scan, read on the first call and kept with the generation. */
  siteColumns: () => SiteColumns;
  /** Oldest date among the page lists in use, YYYY-MM-DD. Undefined before the first. */
  readonly sitemapDate: string | undefined;
  /** Files the sitemap index names. Undefined until it has been read. */
  readonly sitemapFilesExpected: number | undefined;
  readonly sitemapFilesRead: number;
  /** Tour paths from the same page lists as `listed`, pinned for this request. */
  readonly tourPaths: ReadonlyMap<string, string>;
}

/** An open generation, shared by the requests using it. */
class Generation {
  readonly current: CurrentGeneration;
  readonly #handle: ReadHandle;
  #columns: SiteColumns | undefined;
  #isRetired = false;
  #users = 0;

  constructor(current: CurrentGeneration, handle: ReadHandle) {
    this.current = current;
    this.#handle = handle;
  }

  borrow(pages: ListedIndex): Directory {
    this.#users++;
    let isReleased = false;
    return {
      dataAsOf: this.current.exportDate,
      handle: this.#handle,
      listed: (kind, id) => pages.lookup(kind, id),
      tourPaths: pages.tourPaths,
      siteColumns: () => {
        this.#columns ??= readSiteColumns(this.#handle);
        return this.#columns;
      },
      sitemapDate: pages.sitemapDate,
      sitemapFilesExpected: pages.filesExpected,
      sitemapFilesRead: pages.filesRead,
      [Symbol.dispose]: () => {
        if (isReleased) return;
        isReleased = true;
        this.#users--;
        this.#closeWhenIdle();
      },
    };
  }

  canRead(): boolean {
    return answersReads(this.#handle);
  }

  /** Hands out no more; closes the file once nothing uses it. */
  retire(): void {
    this.#isRetired = true;
    this.#closeWhenIdle();
  }

  #closeWhenIdle(): void {
    if (this.#isRetired && this.#users === 0) this.#handle.close();
  }
}

/** What `control.db` says about the export job, or why it can't be opened. */
type Activity =
  | { isRunning: boolean; job: JobRecord; progress: BuildProgress | undefined }
  | { unwritable: string };

class DirectoryStore {
  readonly #dir: string;
  readonly #options: StoreOptions;
  #catchingUp: Promise<void> | undefined;
  #generation: Generation | undefined;
  /** The version of `current.json` that `#generation` was opened from. */
  #generationVersion: string | undefined;
  #pages = new ListedIndex(undefined);
  #pagesVersion: string | undefined;
  /** The version of `current.json` whose file didn't open, and when that was last tried. */
  #unopened: { triedAt: number; version: string } | undefined;

  constructor(options: StoreOptions) {
    this.#options = options;
    this.#dir = versionDir(options.mirrorDir);
  }

  async borrow(signal: AbortSignal): Promise<Directory> {
    const directory = await this.find(signal);
    if (directory) return directory;
    throw this.#unavailable(await this.#activity());
  }

  async find(signal: AbortSignal): Promise<Directory | undefined> {
    signal.throwIfAborted();
    await this.#catchUp();
    signal.throwIfAborted();
    // Read again rather than returned by `#catchUp`: only the current generation is sure to be open.
    return this.#generation?.borrow(this.#pages);
  }

  async status(): Promise<BuildStatus> {
    await this.#catchUp();
    const activity = await this.#activity();
    const { autoBuild } = this.#options;
    const current = this.#generation?.current;
    const { filesExpected, filesRead, sitemapDate } = this.#pages;
    const status: BuildStatus = {
      state: this.#state(activity),
      ...(current && {
        directory: {
          counts: current.counts,
          exportDate: current.exportDate,
          sitemapFilesRead: filesRead,
          ...(filesExpected !== undefined && { sitemapFilesExpected: filesExpected }),
          ...(sitemapDate !== undefined && { sitemapDate }),
        },
      }),
    };
    if ('unwritable' in activity) {
      // A read-only mount is a normal way to serve, unless this server is meant to refresh it.
      return autoBuild
        ? { ...status, lastError: `The directory folder can't be written: ${activity.unwritable}` }
        : status;
    }
    const { isRunning, job, progress } = activity;
    return {
      ...status,
      ...(progress && { phase: progress.phase, bytesDone: progress.bytesDone }),
      ...(progress?.bytesTotal !== undefined && { bytesTotal: progress.bytesTotal }),
      ...(job.lastError !== undefined && { lastError: job.lastError }),
      ...(autoBuild &&
        !isRunning &&
        job.nextAttemptAt !== undefined && {
          nextAttemptAt: new Date(job.nextAttemptAt).toISOString(),
        }),
    };
  }

  close(): void {
    this.#generation?.retire();
    this.#generation = undefined;
  }

  // ── Following the pointer files ─────────────────────────────────────

  /**
   * Makes `#generation` the current one, open and readable, or undefined.
   * Requests that arrive meanwhile wait for the same look and get what it finds.
   */
  #catchUp(): Promise<void> {
    this.#catchingUp ??= this.#follow().finally(() => {
      this.#catchingUp = undefined;
    });
    return this.#catchingUp;
  }

  /**
   * Follows the pointer, and once more when the open generation stopped
   * answering, as after its file was deleted. If that opens nothing, there is none.
   */
  async #follow(): Promise<void> {
    await this.#refresh();
    const lost = this.#generation;
    if (!lost || lost.canRead()) return;
    this.#generationVersion = undefined;
    this.#unopened = undefined;
    await this.#refresh();
    if (this.#generation === lost) this.close();
  }

  /**
   * Picks up whatever a build or a sitemap pass published since the last
   * request. When the files can't be read, what is open keeps answering.
   */
  async #refresh(): Promise<void> {
    try {
      await this.#reload();
    } catch (error) {
      this.#options.log('warning', 'The directory folder could not be read.', {
        reason: describeFailure(error),
      });
    }
  }

  async #reload(): Promise<void> {
    const [version, pagesVersion] = await Promise.all([
      fileVersion(currentFile(this.#dir)),
      fileVersion(listedFile(this.#dir)),
    ]);
    if (pagesVersion !== undefined && pagesVersion !== this.#pagesVersion) {
      this.#pages = new ListedIndex(await readListed(this.#dir));
      this.#pagesVersion = pagesVersion;
    }
    // With the pointer gone, as after a cache cleanup, an open generation still answers.
    if (version === undefined || version === this.#generationVersion) return;
    const now = this.#options.now();
    const failed = this.#unopened?.version === version ? this.#unopened : undefined;
    if (this.#generation && failed && isRecent(failed.triedAt, REOPEN_INTERVAL_MS, now)) return;
    // A second build can replace the pointer and delete this generation's file between the two reads.
    const opened = (await openGeneration(this.#dir)) ?? (await openGeneration(this.#dir));
    if (!opened) {
      if (!failed) {
        this.#options.log('warning', 'The current directory file is missing or damaged.');
      }
      this.#unopened = { triedAt: now, version };
      return;
    }
    this.#generation?.retire();
    this.#generation = new Generation(opened.current, opened.handle);
    this.#generationVersion = version;
    this.#unopened = undefined;
  }

  // ── Why there is no directory ───────────────────────────────────────

  async #activity(): Promise<Activity> {
    let control: ControlDb | undefined;
    try {
      control = await ControlDb.open(this.#dir, this.#options.now);
      return {
        isRunning: control.leaseExpiry('export') !== undefined,
        job: control.job('export'),
        progress: control.progress('export'),
      };
    } catch (error) {
      return { unwritable: describeFailure(error) };
    } finally {
      control?.close();
    }
  }

  #state(activity: Activity): BuildStatus['state'] {
    const isRunning = 'isRunning' in activity && activity.isRunning;
    if (this.#generation) return isRunning ? 'refreshing' : 'ready';
    if (isRunning) return 'building';
    if (!this.#options.autoBuild) return 'off';
    // Not running and never failed: the scheduler is about to start the first build.
    return 'unwritable' in activity || activity.job.failures > 0 ? 'failed' : 'building';
  }

  /** The error a tool reports while there is no directory. */
  #unavailable(activity: Activity): McpError {
    const state = this.#state(activity);
    if (state === 'off') {
      return configurationError(
        'There is no Recreation.gov directory yet, and automatic building is turned off.',
        { reason: 'directory_not_built' },
      );
    }
    if ('unwritable' in activity) {
      return configurationError(
        `The folder for the Recreation.gov directory can't be written, and it holds no directory: ${activity.unwritable}`,
        { reason: 'directory_unwritable' },
      );
    }
    const { job, progress } = activity;
    if (state === 'failed') {
      const nextAttemptAt = job.nextAttemptAt ?? this.#options.now();
      const at = new Date(nextAttemptAt).toISOString();
      return serviceUnavailable(
        `The Recreation.gov directory could not be built. ${job.lastError} The next attempt starts at ${at}.`,
        {
          reason: 'directory_build_failed',
          next_attempt_at: at,
          retryAfter: atLeastMinimum((nextAttemptAt - this.#options.now()) / 1000),
        },
      );
    }
    return serviceUnavailable(
      `First start: ${describeProgress(progress)} This happens once; later starts reuse it.`,
      {
        reason: 'directory_not_ready',
        phase: progress?.phase ?? 'downloading',
        bytes_done: progress?.bytesDone ?? 0,
        ...(progress?.bytesTotal !== undefined && { bytes_total: progress.bytesTotal }),
        retryAfter: atLeastMinimum(secondsLeft(progress)),
      },
    );
  }
}

const atLeastMinimum = (seconds: number) => Math.max(MIN_RETRY_SECONDS, Math.ceil(seconds));

const megabytes = (bytes: number) => Math.round(bytes / 1e6);

function describeProgress(progress: BuildProgress | undefined): string {
  if (!progress) return 'the download of the Recreation.gov directory is about to begin.';
  if (progress.phase !== 'downloading') {
    return 'the Recreation.gov directory is downloaded and being indexed.';
  }
  const { bytesDone, bytesTotal } = progress;
  const amount = bytesTotal === undefined ? '' : ` of ${megabytes(bytesTotal)}`;
  return `downloading the Recreation.gov directory (${megabytes(bytesDone)}${amount} MB).`;
}

/** From the bytes left at the rate so far, plus the time to load and index. */
function secondsLeft(progress: BuildProgress | undefined): number {
  if (progress?.phase === 'indexing') return INDEXING_SECONDS;
  if (progress?.phase === 'loading') return LOADING_SECONDS;
  const { bytesDone = 0, bytesTotal = 0, startedAt = 0, updatedAt = 0 } = progress ?? {};
  const bytesPerMs = bytesDone / (updatedAt - startedAt);
  const download = bytesPerMs > 0 ? (bytesTotal - bytesDone) / bytesPerMs / 1000 : DOWNLOAD_SECONDS;
  return download + LOADING_SECONDS;
}

// ── Accessors ───────────────────────────────────────────────────────────

let store: DirectoryStore | undefined;

function getStore(): DirectoryStore {
  if (!store) throw new Error('The directory store is not open; call openStore() in setup().');
  return store;
}

/** Opens the store on the configured folder. Call once, in `setup()`. */
export function openStore(options: Partial<StoreOptions> = {}): void {
  const { autoBuild, mirrorDir } = getServerConfig();
  store = new DirectoryStore({
    autoBuild,
    log: frameworkLog,
    mirrorDir,
    now: Date.now,
    ...options,
  });
}

/** Lets go of the current generation. Call in `teardown()`. */
export function closeStore(): void {
  store?.close();
  store = undefined;
}

/**
 * The current directory, for one request: `using directory = await getDirectory(ctx.signal)`.
 *
 * @throws {McpError} With `data.reason` set to `directory_not_ready`,
 *   `directory_build_failed`, `directory_not_built`, or `directory_unwritable`
 *   when there is none.
 */
export async function getDirectory(signal: AbortSignal): Promise<Directory> {
  return await getStore().borrow(signal);
}

/**
 * The current directory, for a request that is better with one and can answer
 * without: undefined when none is open. It looks at the files and never waits
 * for a build. Take it with `using`, as from {@link getDirectory}.
 */
export async function findDirectory(signal: AbortSignal): Promise<Directory | undefined> {
  return await getStore().find(signal);
}

/** Progress and outcome of builds, and what the directory holds. Never throws once the store is open. */
export async function getStatus(): Promise<BuildStatus> {
  return await getStore().status();
}

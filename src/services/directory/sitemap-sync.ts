/**
 * @fileoverview Reads Recreation.gov's sitemaps to learn which records have a
 * page. The host asks for 10 seconds between requests, so a full pass takes
 * about four minutes; each file is stored as soon as it is read, and a pass that
 * was cut short continues where it stopped.
 * @module services/directory/sitemap-sync
 */

import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { buildFailure } from './build-errors.js';
import { CHECK_INTERVAL_MS, type ControlDb } from './control-db.js';
import {
  type ListedFile,
  type ListedPages,
  readListed,
  versionDir,
  writeListed,
} from './current-files.js';
import { decodeEntities } from './html-entities.js';
import { type HttpDeps, send, unexpectedStatus } from './http-client.js';
import { type HeldLease, runJob } from './job-runner.js';
import { type DirectoryLog, describeFailure } from './log.js';
import { isRecent } from './recorded-time.js';
import { SCHEMA_VERSION } from './schema.js';
import { SITE_URL } from './types.js';

const INDEX_PATH = '/sitemap.xml.gz';

/** `Crawl-delay` in the site's robots.txt. */
export const CRAWL_DELAY_MS = 10_000;

/** Single campsites, site search, and the site's own pages list no record; robots.txt disallows `/api`. */
const SKIPPED_TYPE = /^(?:api|campsites.*|navigation|search)$/;
const SITEMAP_PATH = /^\/([\w-]+)\/[\w.-]+\.xml(?:\.gz)?$/;

/**
 * What the sitemap protocol allows in one file, packed or not. The largest one
 * published on 2026-12-22 came to 8.7 MB and 5,487 pages.
 */
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_FILE_PAGES = 50_000;
/** About four times what the index names. At the crawl delay, this many still fit within a pass's deadline. */
const MAX_FILES = 100;
const GZIP_MAGIC = 0x1f8b;

/** What a pass needs from outside. */
export interface SitemapDeps extends Pick<HttpDeps, 'fetch' | 'sleep'> {
  log: DirectoryLog;
  now: () => number;
}

export interface SitemapOptions {
  control: ControlDb;
  crawlDelayMs: number;
  deadlineMs: number;
  mirrorDir: string;
  signal: AbortSignal;
  siteUrl: string;
}

export interface SitemapResult {
  /** Files the index names, skipped types left out. */
  expected: number;
  /** Files whose much smaller set was held back. */
  held: string[];
  /** Files requested in this pass. */
  read: number;
}

/**
 * Reads the index and every file that wasn't read within the last day. Records
 * the outcome in `control.db`; an abort through `options.signal` is not one.
 *
 * @throws {McpError} `lease_held` when another process is reading them,
 *   `lease_lost` when another process took over, `source_unreachable` when the
 *   index can't be read, `sitemap_incomplete` when some files couldn't be.
 */
export function syncSitemaps(deps: SitemapDeps, options: SitemapOptions): Promise<SitemapResult> {
  return runJob({ ...options, job: 'sitemaps' }, (lease) =>
    new SitemapPass(deps, options, lease).run(),
  );
}

class SitemapPass {
  readonly #deps: SitemapDeps;
  readonly #dir: string;
  readonly #lease: HeldLease;
  readonly #options: SitemapOptions;
  #requests = 0;

  constructor(deps: SitemapDeps, options: SitemapOptions, lease: HeldLease) {
    this.#deps = deps;
    this.#options = options;
    this.#lease = lease;
    this.#dir = versionDir(options.mirrorDir);
  }

  async run(): Promise<SitemapResult> {
    this.#cleanUp();
    const expected = this.#sitemapFiles(await this.#fetch(INDEX_PATH));
    const stored = (await readListed(this.#dir))?.files ?? {};
    // A type that left the index is dropped with its set.
    const files = Object.fromEntries(
      expected.flatMap((path) => (stored[path] ? [[path, stored[path]]] : [])),
    );
    this.#store({ expected, files });

    const failures: string[] = [];
    const held: string[] = [];
    let read = 0;
    for (const path of expected) {
      const previous = files[path];
      const checkedAt = previous && Date.parse(previous.checkedAt);
      if (checkedAt !== undefined && isRecent(checkedAt, CHECK_INTERVAL_MS, this.#deps.now())) {
        continue;
      }
      read++;
      let paths: string[];
      try {
        paths = pagePaths(await this.#fetch(path));
      } catch (error) {
        this.#lease.signal.throwIfAborted();
        failures.push(`${path}: ${describeFailure(error)}`);
        continue;
      }
      const next = this.#accept(path, previous, paths);
      if (next.heldCount !== undefined) held.push(path);
      files[path] = next;
      // Outside the `try`: a set that can't be stored ends the pass, since the next one couldn't be either.
      this.#store({ expected, files });
    }
    if (failures.length > 0) {
      throw buildFailure(
        'sitemap_incomplete',
        `${failures.length} of ${expected.length} sitemap files could not be read. ${failures.join(' ')}`,
      );
    }
    return { expected: expected.length, held, read };
  }

  /** The files a successfully read index names, in its order. */
  #sitemapFiles(xml: string): string[] {
    const paths = locations(xml).filter((path) => {
      const type = SITEMAP_PATH.exec(path)?.[1];
      return type !== undefined && !SKIPPED_TYPE.test(type);
    });
    if (!xml.includes('<sitemapindex') || paths.length === 0) {
      throw buildFailure('source_unreachable', 'The sitemap index names no files.');
    }
    const files = [...new Set(paths)];
    if (files.length > MAX_FILES) {
      throw buildFailure(
        'source_unreachable',
        `The sitemap index names ${files.length} files, and this server reads at most ${MAX_FILES}.`,
      );
    }
    return files;
  }

  /**
   * The set to keep. One under half its previous size is held back once, since
   * it is more often a bad file than a season's end, and accepted when the next
   * day's check still finds it that small.
   */
  #accept(path: string, previous: ListedFile | undefined, paths: string[]): ListedFile {
    const checkedAt = new Date(this.#deps.now()).toISOString();
    const isHalved = previous !== undefined && paths.length < previous.paths.length / 2;
    if (isHalved && previous.heldCount === undefined) {
      this.#deps.log('warning', 'A sitemap file shrank by more than half; keeping its last set.', {
        path,
        before: previous.paths.length,
        now: paths.length,
      });
      return { ...previous, checkedAt, heldCount: paths.length };
    }
    return { checkedAt, readAt: checkedAt, paths };
  }

  #store(pages: Omit<ListedPages, 'schemaVersion'>): void {
    this.#lease.publish(() => writeListed(this.#dir, { schemaVersion: SCHEMA_VERSION, ...pages }));
  }

  /** Deletes temporary files a killed pass left. */
  #cleanUp(): void {
    for (const name of readdirSync(this.#dir)) {
      if (/^listed\.json\.\d+\.tmp$/.test(name)) rmSync(join(this.#dir, name), { force: true });
    }
  }

  /**
   * Fetches one file, waiting out the crawl delay first. A failed request isn't
   * repeated within the pass: the next attempt asks only for what is missing.
   */
  async #fetch(path: string): Promise<string> {
    const { crawlDelayMs, siteUrl } = this.#options;
    const { signal } = this.#lease;
    if (this.#requests++ > 0) await this.#deps.sleep(crawlDelayMs, signal);
    const url = new URL(path, siteUrl).href;
    const headers = { 'accept-encoding': 'identity' };
    const exchange = await send(this.#deps, url, { headers }, signal);
    try {
      if (exchange.response.status !== 200) throw unexpectedStatus(url, exchange.response);
      const chunks: Uint8Array[] = [];
      let received = 0;
      for await (const chunk of exchange.body()) {
        received += chunk.length;
        if (received > MAX_FILE_BYTES) throw oversized(path);
        chunks.push(chunk);
      }
      return unpack(Buffer.concat(chunks), path);
    } finally {
      exchange.close();
    }
  }
}

/** The file's text, whether or not the transfer already unpacked it. */
function unpack(bytes: Buffer, path: string): string {
  const isGzip = bytes.length > 2 && bytes.readUInt16BE(0) === GZIP_MAGIC;
  if (!isGzip) return bytes.toString('utf8');
  try {
    return gunzipSync(bytes, { maxOutputLength: MAX_FILE_BYTES }).toString('utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw oversized(path);
    throw buildFailure(
      'source_unreachable',
      `${path} is not a valid gzip file.`,
      {},
      { cause: error },
    );
  }
}

function oversized(path: string): Error {
  return buildFailure(
    'source_unreachable',
    `${path} is over ${MAX_FILE_BYTES / 1024 / 1024} MB, the most a sitemap file may hold.`,
  );
}

/** Every `<loc>` as a path on the site; `<image:loc>` is another element. */
function locations(xml: string): string[] {
  const paths: string[] = [];
  let count = 0;
  for (const [, location = ''] of xml.matchAll(/<loc>([^<]*)<\/loc>/g)) {
    if (++count > MAX_FILE_PAGES) {
      throw buildFailure(
        'source_unreachable',
        `The file lists over ${MAX_FILE_PAGES} pages, the most a sitemap file may hold.`,
      );
    }
    const url = URL.parse(decodeEntities(location.trim()), SITE_URL);
    if (url && url.pathname !== '/') paths.push(url.pathname);
  }
  return paths;
}

/** The page paths one sitemap file lists. */
function pagePaths(xml: string): string[] {
  if (!xml.includes('<urlset')) {
    throw buildFailure('source_unreachable', 'The file is not a sitemap.');
  }
  return [...new Set(locations(xml))];
}

/**
 * @fileoverview Both hosts a build reads, on one port of 127.0.0.1: the export,
 * answered by `FakeExportHost`, and a site with an index and two page lists. A
 * test can hold any request until it has done something, or have it refused.
 *
 * Requests are named by what they ask for: `HEAD`, `download 0` (the central
 * directory), `download 1` to `download 18` (the members), or a page list's path.
 *
 * ```ts
 * const host = await LoopbackHost.start();
 * const held = host.hold('download 5');
 * const run = runBuild([], host.sources);
 * await held.reached;
 * held.release();
 * ```
 * @module tests/cli/loopback-host
 */

import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import type { BuildSources } from '@/cli/_run-build.js';
import { ControlDb } from '@/services/directory/control-db.js';
import { versionDir } from '@/services/directory/current-files.js';
import { buildDirectory } from '@/services/directory/directory-builder.js';
import type { ExportTable } from '@/services/directory/export-tables.js';
import { EXPORT_URL } from '@/services/directory/export-zip.js';
import { fixtureZip, smallMembers } from '../fixtures/export-fixture.js';
import { EXPORT_PATH, FakeExportHost } from '../fixtures/export-host.js';

export const INDEX = '/sitemap.xml.gz';
export const PAGE_LISTS = ['/campground/sitemap1.xml.gz', '/permit/sitemap1.xml.gz'] as const;

/** Range requests of one whole build: the central directory and 18 members. */
export const DOWNLOADS = 19;

const locations = (paths: readonly string[]) =>
  paths.map((path) => `<loc>https://www.recreation.gov${path}</loc>`).join('');
const PAGES: ReadonlyMap<string, string> = new Map([
  [INDEX, `<sitemapindex>${locations(PAGE_LISTS)}</sitemapindex>`],
  [PAGE_LISTS[0], `<urlset>${locations(['/camping/campgrounds/f0'])}</urlset>`],
  [PAGE_LISTS[1], `<urlset>${locations(['/permits/f1'])}</urlset>`],
]);

/** A request that waits for the test. */
export interface HeldRequest {
  /** Resolves when the request has arrived. */
  reached: Promise<void>;
  release: () => void;
}

export class LoopbackHost {
  /** Every request in order of arrival, by name. */
  readonly requests: string[] = [];
  readonly #export: FakeExportHost;
  readonly #held = new Map<string, { arrived: () => void; released: Promise<void> }>();
  readonly #refused = new Map<string, number>();
  readonly #releases: (() => void)[] = [];
  readonly #server: Server;
  #downloads = 0;

  private constructor(archive: Buffer) {
    this.#export = new FakeExportHost(archive);
    this.#server = createServer((request, response) => {
      // A client that is gone can't be answered, and that is often the point of the test.
      this.#answer(request, response).catch(() => response.destroy());
    });
  }

  /** Starts serving a small export. Stop it with {@link stop}. */
  static async start(rows?: Partial<Record<ExportTable, number>>): Promise<LoopbackHost> {
    const host = new LoopbackHost(fixtureZip(smallMembers(rows)));
    host.#server.listen(0, '127.0.0.1');
    await once(host.#server, 'listening');
    return host;
  }

  async stop(): Promise<void> {
    for (const release of this.#releases) release();
    this.#server.close();
    this.#server.closeAllConnections();
    await once(this.#server, 'close');
  }

  /** What to pass to `runBuild`: this host, no waiting between page lists, and no size minimum. */
  get sources(): BuildSources {
    const { port } = this.#server.address() as AddressInfo;
    const siteUrl = `http://127.0.0.1:${port}`;
    return { crawlDelayMs: 0, exportUrl: `${siteUrl}${EXPORT_PATH}`, minimumRows: {}, siteUrl };
  }

  /** Range requests for the export so far. */
  get downloads(): number {
    return this.requests.filter((name) => name.startsWith('download')).length;
  }

  /** Replaces the export, as the daily run does. The next build's downloads count from 0 again. */
  publish(etag: string, rows?: Partial<Record<ExportTable, number>>): void {
    this.#export.publish(fixtureZip(smallMembers(rows)), etag);
  }

  /**
   * Publishes the export into a mirror folder from this process, as a build that
   * ran a while ago did. It isn't counted among the requests.
   *
   * @throws When the build rejects the export, which then is on record.
   */
  async build(mirrorDir: string, minimumRows: BuildSources['minimumRows'] = {}): Promise<void> {
    const control = await ControlDb.open(versionDir(mirrorDir));
    try {
      await buildDirectory(
        { ...this.#export.deps, log: () => {}, now: Date.now },
        {
          acceptShrink: false,
          control,
          deadlineMs: 60_000,
          exportUrl: EXPORT_URL,
          minimumRows,
          mirrorDir,
          signal: new AbortController().signal,
        },
      );
    } finally {
      control.close();
    }
  }

  /** Holds the next request with this name. */
  hold(name: string): HeldRequest {
    const arrival = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    this.#releases.push(release.resolve);
    this.#held.set(name, { arrived: arrival.resolve, released: release.promise });
    return { reached: arrival.promise, release: release.resolve };
  }

  /** Answers every request with this name with a status, until it is called without one. */
  refuse(name: string, status?: number): void {
    if (status === undefined) this.#refused.delete(name);
    else this.#refused.set(name, status);
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const name = this.#nameOf(request);
    this.requests.push(name);
    const held = this.#held.get(name);
    if (held) {
      this.#held.delete(name);
      held.arrived();
      await held.released;
    }
    const refused = this.#refused.get(name);
    if (refused !== undefined) {
      response.writeHead(refused).end();
      return;
    }
    const page = PAGES.get(name);
    if (page !== undefined) {
      response.writeHead(200).end(gzipSync(page));
      return;
    }
    const answer = await this.#export.deps.fetch(EXPORT_URL, {
      method: request.method ?? 'GET',
      headers: request.headers as Record<string, string>,
    });
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    if (answer.body) for await (const chunk of answer.body) response.write(chunk);
    response.end();
  }

  #nameOf({ headers, method, url = '' }: IncomingMessage): string {
    if (url !== EXPORT_PATH) return url;
    if (method === 'HEAD') {
      this.#downloads = 0;
      return 'HEAD';
    }
    return headers.range ? `download ${this.#downloads++}` : 'the whole export';
  }
}

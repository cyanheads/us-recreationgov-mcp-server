/**
 * @fileoverview A fake `fetch` that serves one archive the way
 * `ridb.recreation.gov` serves the export: HEAD, conditional HEAD, byte ranges
 * guarded by `If-Match`, and the whole file for a request without a range. Any
 * other URL is refused. Requests and retry waits are recorded, and a test can
 * replace or cut any answer.
 *
 * ```ts
 * const host = new FakeExportHost(fixtureZip());
 * const head = await headExport(host.deps, EXPORT_URL, undefined, signal);
 * expect(host.requests).toHaveLength(1);
 * ```
 * @module tests/fixtures/export-host
 */

import type { HttpDeps } from '@/services/directory/http-client.js';

export const EXPORT_HOST = 'ridb.recreation.gov';
export const EXPORT_PATH = '/downloads/RIDBFullExport_V1_CSV.zip';

/** The day the fixture rows were exported, and the header that says so. */
export const EXPORT_DATE = '2026-12-21';
export const LAST_MODIFIED = 'Mon, 21 Dec 2026 18:47:08 GMT';
export const EXPORT_ETAG = '"0f1e2d3c4b5a69788796a5b4c3d2e1f0"';

export interface HostRequest {
  headers: Headers;
  method: string;
  /** First and last byte asked for, when the request has a `Range`. */
  range?: { first: number; last: number };
  url: URL;
}

/** Ends the regular answer's body early: `drop` fails the read, `end` closes it as if complete. */
export interface CutAnswer {
  afterBytes: number;
  how: 'drop' | 'end';
}

export interface ExportHostOptions {
  /** Bytes per body chunk. An odd size keeps chunk edges off row and field edges. */
  chunkBytes?: number;
  /**
   * Called for every request with its position, from 0. A `Response` replaces
   * the regular answer and a {@link CutAnswer} shortens it.
   */
  intercept?: (
    request: HostRequest,
    index: number,
  ) => CutAnswer | Response | Promise<Response> | undefined;
}

export class FakeExportHost {
  /** Pass this wherever the code takes its outside world. `sleep` returns at once. */
  readonly deps: HttpDeps;
  readonly requests: HostRequest[] = [];
  /** Milliseconds of each wait between attempts. */
  readonly waits: number[] = [];
  /** Body bytes handed over so far. */
  bytesServed = 0;

  #archive: Buffer;
  #etag: string;
  readonly #options: ExportHostOptions;

  constructor(archive: Buffer, options: ExportHostOptions = {}) {
    this.#archive = archive;
    this.#etag = EXPORT_ETAG;
    this.#options = options;
    this.deps = {
      fetch: (url, init) => this.#fetch(url, init),
      sleep: (ms, signal) => {
        this.waits.push(ms);
        return signal.aborted ? Promise.reject(signal.reason) : Promise.resolve();
      },
    };
  }

  /** Replaces the export, as the daily run does. */
  publish(archive: Buffer, etag: string): void {
    this.#archive = archive;
    this.#etag = etag;
  }

  /** The range requests, as `first-last` pairs. */
  get ranges(): string[] {
    return this.requests.flatMap(({ range }) => (range ? [`${range.first}-${range.last}`] : []));
  }

  async #fetch(address: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(address);
    const headers = new Headers(init.headers);
    const range = /^bytes=(\d+)-(\d+)$/.exec(headers.get('range') ?? '');
    const request: HostRequest = {
      url,
      headers,
      method: init.method ?? 'GET',
      ...(range && { range: { first: Number(range[1]), last: Number(range[2]) } }),
    };
    const index = this.requests.push(request) - 1;
    if (url.protocol !== 'https:' || url.hostname !== EXPORT_HOST || url.pathname !== EXPORT_PATH) {
      throw new Error(`Unexpected request: ${request.method} ${address}`);
    }
    const signal = init.signal ?? undefined;
    signal?.throwIfAborted();
    const answer = this.#options.intercept?.(request, index);
    if (answer instanceof Response || answer instanceof Promise)
      return untilAborted(answer, signal);
    return this.#respond(request, answer, signal);
  }

  #respond(
    { headers, method, range }: HostRequest,
    cut: CutAnswer | undefined,
    signal: AbortSignal | undefined,
  ): Response {
    const archive = this.#archive;
    const identity = { etag: this.#etag, 'last-modified': LAST_MODIFIED };
    if (headers.has('if-match') && headers.get('if-match') !== this.#etag) {
      return new Response('<PreconditionFailed>', { status: 412 });
    }
    if (headers.get('if-none-match') === this.#etag) {
      return new Response(null, { status: 304, headers: identity });
    }
    if (method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: { ...identity, 'content-length': String(archive.length) },
      });
    }
    if (!range) return new Response(this.#body(archive, cut, signal), { headers: identity });
    const bytes = archive.subarray(range.first, range.last + 1);
    return new Response(this.#body(bytes, cut, signal), {
      status: 206,
      headers: {
        ...identity,
        'content-range': `bytes ${range.first}-${range.first + bytes.length - 1}/${archive.length}`,
      },
    });
  }

  /** Streams on demand, so an unread body counts no bytes. */
  #body(
    bytes: Buffer,
    cut: CutAnswer | undefined,
    signal: AbortSignal | undefined,
  ): ReadableStream<Uint8Array> {
    const { chunkBytes = 4093 } = this.#options;
    const limit = Math.min(cut?.afterBytes ?? Infinity, bytes.length);
    let position = 0;
    return new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        },
        pull: (controller) => {
          if (position >= limit) {
            if (cut?.how === 'drop') controller.error(new TypeError('terminated'));
            else controller.close();
            return;
          }
          const chunk = bytes.subarray(position, Math.min(position + chunkBytes, limit));
          position += chunk.length;
          this.bytesServed += chunk.length;
          controller.enqueue(new Uint8Array(chunk));
        },
      },
      { highWaterMark: 0 },
    );
  }
}

/** The answer, or the abort when it comes first: a `fetch` that never answers ends that way. */
function untilAborted(
  answer: Response | Promise<Response>,
  signal: AbortSignal | undefined,
): Promise<Response> {
  if (!signal) return Promise.resolve(answer);
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    Promise.resolve(answer).then(resolve, reject);
  });
}

/**
 * @fileoverview The one HTTP boundary of a build. The framework's fetch helper
 * throws on every status outside 2xx, while 206, 304, and 412 are ordinary
 * answers here, so this client returns the response and lets each caller decide.
 * @module services/directory/http-client
 */

import { buildFailure } from './build-errors.js';

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** What a build needs from the outside world; tests replace every member. */
export interface HttpDeps {
  fetch: FetchLike;
  /** Resolves after `ms`, or rejects with the signal's reason when it aborts first. */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Longest silence allowed before the headers and between two body chunks. */
const IDLE_TIMEOUT_MS = 30_000;
const RETRY_DELAYS_MS = [1_000, 3_000, 9_000] as const;
const MAX_RETRY_AFTER_MS = 60_000;
const TRANSIENT_STATUSES: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504]);
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
/** Redirects followed for one request; the answer after that is given to the caller as it is. */
const MAX_REDIRECTS = 5;

/** Names the server and where it lives, so an operator can tell who is asking. */
const USER_AGENT =
  'us-recreationgov-mcp-server (+https://github.com/cyanheads/us-recreationgov-mcp-server)';

/** Default {@link HttpDeps.sleep}. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** An answered request. Always {@link close} it; that also drops an unread body. */
export interface HttpExchange {
  /** Yields the body as it arrives, failing when the connection drops or goes quiet. */
  body(): AsyncGenerator<Uint8Array>;
  close(): void;
  response: Response;
}

/**
 * Sends one request. The idle timeout covers the headers and every gap between
 * chunks; the total time is the caller's `signal` to bound.
 *
 * A redirect is followed within the same scheme, host, and port only, so a build
 * reads the site it was sent to and no other hears from it.
 *
 * @throws {McpError} `source_unreachable` when no answer arrives or the answer
 *   points to another site. The caller's own abort is rethrown as it is.
 */
export async function send(
  deps: HttpDeps,
  url: string,
  init: { headers?: Record<string, string>; method?: 'GET' | 'HEAD' },
  signal: AbortSignal,
): Promise<HttpExchange> {
  const idle = new AbortController();
  const timer = setTimeout(() => {
    idle.abort(new Error(`No data for ${IDLE_TIMEOUT_MS / 1000} seconds`));
  }, IDLE_TIMEOUT_MS);
  const close = () => {
    clearTimeout(timer);
    idle.abort();
  };
  const failed = (error: unknown) => {
    close();
    if (signal.aborted) return signal.reason;
    return buildFailure(
      'source_unreachable',
      `${new URL(url).host} did not complete the request.`,
      {},
      { cause: error },
    );
  };
  let response: Response;
  let address = new URL(url);
  for (let redirects = 0; ; redirects++) {
    timer.refresh();
    try {
      response = await deps.fetch(address.href, {
        method: init.method ?? 'GET',
        headers: { 'user-agent': USER_AGENT, ...init.headers },
        redirect: 'manual',
        signal: AbortSignal.any([signal, idle.signal]),
      });
    } catch (error) {
      throw failed(error);
    }
    const target = redirectTarget(response, address);
    if (!target || redirects === MAX_REDIRECTS) break;
    if (target.origin !== address.origin) {
      close();
      throw buildFailure(
        'source_unreachable',
        `${address.host} redirected to ${target.protocol}//${target.host}, which is another site.`,
        { transient: false },
      );
    }
    await response.body?.cancel();
    address = target;
  }
  return {
    response,
    close,
    async *body() {
      const reader = response.body?.getReader();
      if (!reader) return;
      for (;;) {
        timer.refresh();
        let chunk: Awaited<ReturnType<typeof reader.read>>;
        try {
          chunk = await reader.read();
        } catch (error) {
          throw failed(error);
        }
        if (chunk.done) return;
        yield chunk.value;
      }
    },
  };
}

/** Where a redirect points, or undefined for any other answer and for one without a usable address. */
function redirectTarget({ headers, status }: Response, from: URL): URL | undefined {
  const location = REDIRECT_STATUSES.has(status) ? headers.get('location') : null;
  return (location !== null && URL.parse(location, from)) || undefined;
}

/** The failure for a status the caller has no use for. */
export function unexpectedStatus(url: string, response: Response): Error {
  const { status } = response;
  return buildFailure(
    'source_unreachable',
    `${new URL(url).host} answered ${status} for ${new URL(url).pathname}.`,
    {
      status,
      transient: TRANSIENT_STATUSES.has(status),
      retryAfterMs: retryAfterMs(response.headers.get('retry-after')),
    },
  );
}

function retryAfterMs(header: string | null): number | undefined {
  const seconds = header === null ? Number.NaN : Number(header);
  return Number.isFinite(seconds) && seconds >= 0
    ? Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
    : undefined;
}

/**
 * Waits before retry number `attempt` (from 0).
 *
 * @returns False when the failure isn't transient or the attempts are used up.
 */
export async function waitToRetry(
  deps: HttpDeps,
  error: unknown,
  attempt: number,
  signal: AbortSignal,
): Promise<boolean> {
  const delay = RETRY_DELAYS_MS[attempt];
  if (delay === undefined || signal.aborted || !isTransient(error)) return false;
  const { retryAfterMs: requested } = (error as { data: { retryAfterMs?: number } }).data;
  await deps.sleep(Math.max(delay, requested ?? 0), signal);
  return true;
}

/** Network failures and the transient statuses; every other status is an answer. */
function isTransient(error: unknown): boolean {
  const data = (error as { data?: { reason?: unknown; transient?: unknown } } | null)?.data;
  return data?.reason === 'source_unreachable' && data.transient !== false;
}

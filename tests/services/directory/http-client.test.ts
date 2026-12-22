/**
 * @fileoverview Tests for the build's HTTP boundary: the idle timeout, which
 * failures are worth another try, and how long to wait for it. The clock is fake.
 * @module tests/services/directory/http-client.test
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildFailure } from '@/services/directory/build-errors.js';
import { EXPORT_URL } from '@/services/directory/export-zip.js';
import {
  type HttpDeps,
  send,
  sleep,
  unexpectedStatus,
  waitToRetry,
} from '@/services/directory/http-client.js';
import { FakeExportHost } from '../../fixtures/export-host.js';

const live = new AbortController().signal;

/** Records how a promise ends without waiting for it. */
function outcomeOf(promise: Promise<unknown>): { error?: unknown; state: string; value?: unknown } {
  const outcome: ReturnType<typeof outcomeOf> = { state: 'pending' };
  promise.then(
    (value) => Object.assign(outcome, { state: 'resolved', value }),
    (error: unknown) => Object.assign(outcome, { state: 'rejected', error }),
  );
  return outcome;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  expect(vi.getTimerCount(), 'timers left running').toBe(0);
  vi.useRealTimers();
});

describe('send', () => {
  const hostAnswering = (answer: () => Promise<Response> | Response) =>
    new FakeExportHost(Buffer.alloc(0), { intercept: answer });

  it('says who is asking, with a page and no email address', async () => {
    const host = hostAnswering(() => new Response('ok'));
    const exchange = await send(host.deps, EXPORT_URL, { headers: { range: 'bytes=0-1' } }, live);
    exchange.close();
    const headers = host.requests[0]?.headers;
    expect(headers?.get('user-agent')).toMatch(/^us-recreationgov-mcp-server \(\+https:/);
    expect(headers?.get('user-agent')).not.toContain('@');
    expect(headers?.get('range')).toBe('bytes=0-1');
  });

  it('gives up on a host that stays silent for 30 seconds', async () => {
    const host = hostAnswering(() => new Promise<Response>(() => {}));
    const sent = outcomeOf(send(host.deps, EXPORT_URL, {}, live));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(sent.state).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toMatchObject({
      state: 'rejected',
      error: {
        message: 'ridb.recreation.gov did not complete the request.',
        data: { reason: 'source_unreachable' },
      },
    });
  });

  it('allows a slow body as long as bytes keep coming, then gives up when they stop', async () => {
    let push: (text: string) => void = () => {};
    const host = new FakeExportHost(Buffer.alloc(0));
    const stream = (signal: AbortSignal) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          push = (text) => controller.enqueue(Buffer.from(text));
          signal.addEventListener('abort', () => controller.error(signal.reason));
        },
      });
    const deps: HttpDeps = {
      ...host.deps,
      fetch: (_url, init) => Promise.resolve(new Response(stream(init?.signal as AbortSignal))),
    };
    const exchange = await send(deps, EXPORT_URL, {}, live);
    const chunks: string[] = [];
    const read = outcomeOf(
      (async () => {
        for await (const chunk of exchange.body()) chunks.push(Buffer.from(chunk).toString());
      })(),
    );
    for (const text of ['a', 'b', 'c']) {
      await vi.advanceTimersByTimeAsync(25_000);
      push(text);
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(chunks).toEqual(['a', 'b', 'c']);
    expect(read.state).toBe('pending');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(read).toMatchObject({
      state: 'rejected',
      error: { data: { reason: 'source_unreachable' } },
    });
  });

  it('rethrows the caller’s own abort untouched', async () => {
    const caller = new AbortController();
    const stop = new Error('shutting down');
    const host = hostAnswering(() => new Promise<Response>(() => {}));
    const sent = outcomeOf(send(host.deps, EXPORT_URL, {}, caller.signal));
    caller.abort(stop);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.state).toBe('rejected');
    expect(sent.error).toBe(stop);
  });

  it('keeps the network error as the cause', async () => {
    const offline = new TypeError('fetch failed');
    const host = hostAnswering(() => Promise.reject(offline));
    await expect(send(host.deps, EXPORT_URL, {}, live)).rejects.toMatchObject({
      cause: offline,
      data: { reason: 'source_unreachable' },
    });
  });
});

describe('sleep', () => {
  it('resolves after the time given', async () => {
    const slept = outcomeOf(sleep(1000, live));
    await vi.advanceTimersByTimeAsync(999);
    expect(slept.state).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(slept.state).toBe('resolved');
  });

  it('ends at once with the reason of an abort', async () => {
    const caller = new AbortController();
    const stop = new Error('shutting down');
    const slept = outcomeOf(sleep(60_000, caller.signal));
    caller.abort(stop);
    await vi.advanceTimersByTimeAsync(0);
    expect(slept).toMatchObject({ state: 'rejected', error: stop });
    await expect(sleep(60_000, caller.signal)).rejects.toBe(stop);
  });
});

describe('waitToRetry', () => {
  const answer = (status: number, retryAfter?: string) =>
    unexpectedStatus(
      EXPORT_URL,
      new Response(null, { status, headers: retryAfter ? { 'retry-after': retryAfter } : {} }),
    );
  const dropped = buildFailure('source_unreachable', 'The connection closed.');

  /** Whether another try is worth it, and what was waited. */
  async function decide(error: unknown, attempt = 0) {
    const { deps, waits } = new FakeExportHost(Buffer.alloc(0));
    return { again: await waitToRetry(deps, error, attempt, live), waits };
  }

  it('waits 1, 3, and 9 seconds, then stops', async () => {
    expect(await decide(dropped, 0)).toEqual({ again: true, waits: [1000] });
    expect(await decide(dropped, 1)).toEqual({ again: true, waits: [3000] });
    expect(await decide(dropped, 2)).toEqual({ again: true, waits: [9000] });
    expect(await decide(dropped, 3)).toEqual({ again: false, waits: [] });
  });

  it.each([408, 429, 500, 502, 503, 504])('tries again after %i', async (status) => {
    expect((await decide(answer(status))).again).toBe(true);
  });

  it.each([400, 401, 403, 404, 410, 416, 501])('takes %i as the answer', async (status) => {
    expect(await decide(answer(status))).toEqual({ again: false, waits: [] });
  });

  it.each([
    ['20', 20_000],
    ['0', 1000],
    ['3600', 60_000],
    ['Wed, 23 Dec 2026 10:00:00 GMT', 1000],
    ['-5', 1000],
  ])('honors Retry-After %j within a minute', async (header, waited) => {
    expect((await decide(answer(429, header))).waits).toEqual([waited]);
  });

  it.each([
    ['an export that changed', buildFailure('export_changed', 'Changed.')],
    ['an ignored range', buildFailure('range_ignored', 'Whole file.')],
    ['a corrupt member', buildFailure('export_corrupt', 'Bad checksum.')],
    ['a programming error', new TypeError('x is not a function')],
    ['nothing at all', undefined],
  ])('does not repeat %s', async (_what, error) => {
    expect(await decide(error)).toEqual({ again: false, waits: [] });
  });

  it('does not wait for a caller that has stopped', async () => {
    const { deps, waits } = new FakeExportHost(Buffer.alloc(0));
    expect(await waitToRetry(deps, dropped, 0, AbortSignal.abort())).toBe(false);
    expect(waits).toEqual([]);
  });
});

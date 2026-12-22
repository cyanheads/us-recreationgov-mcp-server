/**
 * @fileoverview Tests for where a request may end up. Two real hosts on
 * 127.0.0.1 and the runtime's own `fetch`, since following a redirect is
 * something `fetch` does by itself unless it is told not to.
 * @module tests/services/directory/http-redirects.test
 */

import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, onTestFinished } from 'vitest';
import { type HttpDeps, send, waitToRetry } from '@/services/directory/http-client.js';

const live = new AbortController().signal;
const deps: HttpDeps = { fetch, sleep: () => Promise.resolve() };

interface RealHost {
  origin: string;
  /** Method and path of each request, in order. */
  requests: string[];
}

/** Starts a host that redirects each path in `redirects` and answers any other with its name. */
async function startHost(
  redirects: Record<string, string> = {},
  onRequest: (request: IncomingMessage) => void = () => {},
): Promise<RealHost> {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const { method, url = '' } = request;
    requests.push(`${method} ${url}`);
    onRequest(request);
    const location = redirects[url];
    if (location === undefined) response.writeHead(200).end(`page ${url}`);
    else response.writeHead(302, { location }).end('moved');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(async () => {
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  });
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

/** Sends a request and reads what comes back. */
async function read(url: string): Promise<{ status: number; text: string }> {
  const exchange = await send(deps, url, {}, live);
  try {
    const chunks: Uint8Array[] = [];
    for await (const chunk of exchange.body()) chunks.push(chunk);
    return { status: exchange.response.status, text: Buffer.concat(chunks).toString() };
  } finally {
    exchange.close();
  }
}

describe('a redirect', () => {
  it('to another host is an error that names it, and that host hears nothing', async () => {
    const other = await startHost();
    const site = await startHost({ '/export.zip': `${other.origin}/export.zip` });
    const error = await read(`${site.origin}/export.zip`).catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      message: `${new URL(site.origin).host} redirected to ${other.origin}, which is another site.`,
      data: { reason: 'source_unreachable' },
    });
    expect(other.requests).toEqual([]);
    // Asking again would get the same answer.
    expect(await waitToRetry(deps, error, 0, live)).toBe(false);
  });

  it('to another host at the end of a chain is one too', async () => {
    const other = await startHost();
    const site = await startHost({ '/a': '/b', '/b': `${other.origin}/c` });
    await expect(read(`${site.origin}/a`)).rejects.toThrow(other.origin);
    expect(site.requests).toEqual(['GET /a', 'GET /b']);
    expect(other.requests).toEqual([]);
  });

  it.each([
    ['another scheme', (host: string) => `https://${host}/b`],
    ['a file on this machine', () => 'file:///etc/hosts'],
  ])('to %s is one too', async (_what, target) => {
    const redirects: Record<string, string> = {};
    const site = await startHost(redirects);
    redirects['/a'] = target(new URL(site.origin).host);
    await expect(read(`${site.origin}/a`)).rejects.toMatchObject({
      message: expect.stringContaining('which is another site'),
    });
    expect(site.requests).toEqual(['GET /a']);
  });

  it('on the same host is followed with the same method and headers', async () => {
    const ranges: (string | undefined)[] = [];
    const site = await startHost({ '/a': '/b', '/b': 'c?d=1' }, ({ headers }) =>
      ranges.push(headers.range),
    );
    expect(await read(`${site.origin}/a`)).toEqual({ status: 200, text: 'page /c?d=1' });
    const exchange = await send(
      deps,
      `${site.origin}/a`,
      { method: 'HEAD', headers: { range: 'bytes=0-1' } },
      live,
    );
    exchange.close();
    expect(site.requests).toEqual([
      'GET /a',
      'GET /b',
      'GET /c?d=1',
      'HEAD /a',
      'HEAD /b',
      'HEAD /c?d=1',
    ]);
    expect(ranges.slice(3)).toEqual(['bytes=0-1', 'bytes=0-1', 'bytes=0-1']);
  });

  it('that leads back to itself is given to the caller after five', async () => {
    const site = await startHost({ '/a': '/a' });
    expect((await read(`${site.origin}/a`)).status).toBe(302);
    expect(site.requests).toHaveLength(6);
  });

  it('without a usable address is given to the caller', async () => {
    const site = await startHost({ '/a': 'http://[' });
    expect((await read(`${site.origin}/a`)).status).toBe(302);
    expect(site.requests).toEqual(['GET /a']);
  });
});

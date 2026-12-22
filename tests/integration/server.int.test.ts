/**
 * @fileoverview Starts the real entry point as a client does, over stdio and over
 * HTTP on a free loopback port, against a fixture directory. Automatic builds are
 * off, so nothing is downloaded.
 * @module tests/integration/server.int.test
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, expect, it } from 'vitest';
import { buildFixtureDirectory } from '../fixtures/export-fixture.js';
import { tempDir } from '../fixtures/temp-dir.js';

const ENTRY = fileURLToPath(new URL('../../src/index.ts', import.meta.url));
const THREE = [
  'recreation_find_campgrounds',
  'recreation_find_campsites',
  'recreation_list_reference',
];
const INITIALIZE = {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'integration-test', version: '1.0.0' },
};
const LOOK_ROCK_CALL = {
  name: 'recreation_find_campsites',
  arguments: {
    facility_ids: ['10207636'],
    rig: { type: 'trailer', length_ft: 30 },
    hookups: ['electric'],
  },
};

interface Response {
  error?: { message: string };
  id: number;
  /** Untyped, since each test asserts the shape it reads. */
  result?: any;
}

let mirrorDir: string;
let server: ChildProcess | undefined;

beforeAll(async () => {
  mirrorDir = tempDir();
  await buildFixtureDirectory(mirrorDir);
});
afterEach(() => {
  // Only a test that failed leaves it running.
  if (server?.exitCode === null) server.kill('SIGKILL');
  server = undefined;
});

/** Runs the entry point on Bun, which reads TypeScript and the `@/` paths as they are. */
function start(env: Record<string, string>): ChildProcess {
  server = spawn('bun', [ENTRY], {
    cwd: mirrorDir,
    env: {
      PATH: process.env.PATH,
      HOME: mirrorDir,
      LOGS_DIR: join(mirrorDir, 'logs'),
      RECREATION_AUTO_BUILD: 'false',
      RECREATION_MIRROR_DIR: mirrorDir,
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return server;
}

/** What both transports must answer, given a way to send one request. */
async function expectAnswers(
  send: (method: string, params: object) => Promise<Response>,
): Promise<void> {
  const tools = (await send('tools/list', {})).result.tools as { name: string }[];
  expect(tools.map(({ name }) => name)).toEqual(expect.arrayContaining(THREE));

  const { result } = await send('tools/call', LOOK_ROCK_CALL);
  expect(result.isError ?? false).toBe(false);
  expect(result.structuredContent).toMatchObject({ total: 8, data_as_of: '2026-12-21' });
  expect(result.content[0].text).toContain('Look Rock Campground');

  const failed = await send('tools/call', {
    name: 'recreation_find_campgrounds',
    arguments: { state: 'Utha' },
  });
  expect(failed.result.isError).toBe(true);
  expect(failed.result.structuredContent.error.data.reason).toBe('unknown_state');
}

it('serves over stdio, with only protocol messages on stdout, and stops when asked', async () => {
  const child = start({ MCP_TRANSPORT_TYPE: 'stdio' });
  const exited = once(child, 'exit');
  child.stderr?.resume();
  const waiting = new Map<number, (response: Response) => void>();
  const stray: string[] = [];
  createInterface({ input: child.stdout as NodeJS.ReadableStream }).on('line', (line) => {
    if (!line.startsWith('{"')) {
      stray.push(line);
      return;
    }
    const message = JSON.parse(line) as Response;
    waiting.get(message.id)?.(message);
  });
  let id = 0;
  const write = (message: object) =>
    child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const send = (method: string, params: object) =>
    new Promise<Response>((resolve) => {
      waiting.set(++id, resolve);
      write({ id, method, params });
    });

  const { result } = await send('initialize', INITIALIZE);
  expect(result.serverInfo).toMatchObject({
    name: 'us-recreationgov-mcp-server',
    title: 'us-recreationgov-mcp-server',
  });
  expect(result.instructions).toContain('Data Source: Recreation.gov');
  write({ method: 'notifications/initialized' });
  await expectAnswers(send);
  expect(stray).toEqual([]);

  child.kill('SIGTERM');
  expect(await exited).toEqual([0, null]);
});

it('serves over HTTP on loopback, and stops when asked', async () => {
  // Port 0 takes one that is free, and the log names it once it is open.
  const child = start({
    MCP_TRANSPORT_TYPE: 'http',
    MCP_HTTP_HOST: '127.0.0.1',
    MCP_HTTP_PORT: '0',
  });
  const exited = once(child, 'exit');
  child.stdout?.resume();
  const address = await new Promise<string>((resolve, reject) => {
    createInterface({ input: child.stderr as NodeJS.ReadableStream }).on('line', (line) => {
      const [url] = /http:\/\/127\.0\.0\.1:[1-9]\d*\/mcp/.exec(line) ?? [];
      if (url) resolve(url);
    });
    void exited.then(() => reject(new Error('The server exited before it listened.')));
  });

  let id = 0;
  const send = async (method: string, params: object): Promise<Response> => {
    const response = await fetch(address, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-06-18',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    });
    expect(response.status).toBe(200);
    const body = await response.text();
    const data = body.startsWith('{') ? body : /^data: (\{.*\})$/m.exec(body)?.[1];
    return JSON.parse(data ?? '') as Response;
  };
  expect((await send('initialize', INITIALIZE)).result.serverInfo.name).toBe(
    'us-recreationgov-mcp-server',
  );
  // No session is kept, so a call needs no earlier one.
  await expectAnswers(send);

  child.kill('SIGTERM');
  expect(await exited).toEqual([0, null]);
});

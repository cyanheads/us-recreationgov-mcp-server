/**
 * @fileoverview Starts the real entry point over stdio, before any directory
 * exists, and reads everything it offers: the nine tools, the published skill,
 * and nothing else. `server.int.test.ts` covers the calls and both transports.
 * @module tests/integration/surface.int.test
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { tempDir } from '../fixtures/temp-dir.js';

const ENTRY = fileURLToPath(new URL('../../src/index.ts', import.meta.url));
const SKILL_URI = 'skill://us-recreationgov-guide/SKILL.md';
const SKILL_FILE = new URL('../../skills/us-recreationgov-guide/SKILL.md', import.meta.url);

interface ListedTool {
  description: string;
  name: string;
  outputSchema: {
    properties: Record<string, { items?: { properties: object } }>;
  };
}

interface Response {
  error?: { code: number; message: string };
  id: number;
  /** Untyped, since each test asserts the shape it reads. */
  result?: any;
}

let server: ChildProcess | undefined;
let capabilities: Record<string, unknown>;
let started: Promise<void> | undefined;
const waiting = new Map<number, (response: Response) => void>();
let id = 0;
const write = (message: object) =>
  server?.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const request = (method: string, params: object) =>
  new Promise<Response>((resolve) => {
    waiting.set(++id, resolve);
    write({ id, method, params });
  });
/** Sends one request, to a server that the first one starts. */
async function send(method: string, params: object = {}): Promise<Response> {
  started ??= start();
  await started;
  return request(method, params);
}

async function start(): Promise<void> {
  const home = tempDir();
  server = spawn('bun', [ENTRY], {
    cwd: home,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      LOGS_DIR: join(home, 'logs'),
      MCP_TRANSPORT_TYPE: 'stdio',
      RECREATION_AUTO_BUILD: 'false',
      RECREATION_MIRROR_DIR: join(home, 'mirror'),
    },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  createInterface({ input: server.stdout as NodeJS.ReadableStream }).on('line', (line) => {
    const message = JSON.parse(line) as Response;
    waiting.get(message.id)?.(message);
  });
  const { result } = await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'integration-test', version: '1.0.0' },
  });
  capabilities = result.capabilities;
  write({ method: 'notifications/initialized' });
}
afterAll(async () => {
  if (server?.exitCode !== null) return;
  const exited = once(server, 'exit');
  server.kill('SIGTERM');
  await exited;
});

describe('what the server offers', () => {
  it('is these nine tools', async () => {
    const { result } = await send('tools/list');
    const tools: ListedTool[] = result.tools;
    expect(tools.map(({ name }) => name).sort()).toEqual([
      'recreation_find_areas',
      'recreation_find_campgrounds',
      'recreation_find_campsites',
      'recreation_find_facilities',
      'recreation_find_permit_entries',
      'recreation_find_tours',
      'recreation_get_booking_history',
      'recreation_get_facilities',
      'recreation_list_reference',
    ]);
    for (const { description } of tools) expect(description.length).toBeGreaterThan(40);
    expect(result).not.toHaveProperty('nextCursor');
  });

  it('offers a distance from near only on finders that take a point', async () => {
    const { result } = await send('tools/list');
    const tools: ListedTool[] = result.tools;
    const fields = (tool: string, rows: string) =>
      tools.find(({ name }) => name === tool)?.outputSchema.properties[rows]?.items?.properties;
    const details = fields('recreation_get_facilities', 'facilities');
    for (const field of ['latitude', 'longitude', 'coordinates_source']) {
      expect(details).toHaveProperty(field);
    }
    expect(details).not.toHaveProperty('distance_miles');
    for (const rows of ['areas', 'facilities', 'campgrounds']) {
      expect(fields(`recreation_find_${rows}`, rows)).toHaveProperty('distance_miles');
    }
    const tours = fields('recreation_find_tours', 'tours');
    expect(tours).toHaveProperty('distance_miles');
    expect(tours).toHaveProperty('distance_from_near_miles');
  });

  it('is one resource, the published skill, as it is on disk', async () => {
    const { result } = await send('resources/list');
    expect(result.resources.map(({ uri }: { uri: string }) => uri)).toEqual([SKILL_URI]);
    const { contents } = (await send('resources/read', { uri: SKILL_URI })).result;
    expect(contents).toHaveLength(1);
    expect(contents[0].text).toBe(readFileSync(SKILL_FILE, 'utf8'));
    expect(capabilities).toMatchObject({
      extensions: { 'io.modelcontextprotocol/skills': expect.any(Object) },
    });
  });

  it('is nothing the project was scaffolded with', async () => {
    // A server without prompts may refuse the method instead of listing none.
    const prompts = await send('prompts/list');
    expect(prompts.result?.prompts ?? []).toEqual([]);
    const templates = await send('resources/templates/list');
    const uris = templates.result.resourceTemplates.map(
      ({ uriTemplate }: { uriTemplate: string }) => uriTemplate,
    );
    expect(uris).toEqual(['skill://{+path}']);
    const offered = [
      await send('tools/list'),
      await send('resources/list'),
      prompts,
      templates,
    ].map(({ result }) => JSON.stringify(result ?? {}));
    for (const text of offered) expect(text).not.toMatch(/\becho/i);
  });
});

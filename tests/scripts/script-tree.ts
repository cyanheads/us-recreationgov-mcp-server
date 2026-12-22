/**
 * @fileoverview Runs a maintainer script that writes into the package. Such a
 * script finds `assets/` beside its own folder, so each test runs a copy in a
 * temporary folder and the shipped files are never touched. The copy imports the
 * repository's own `src/`.
 *
 * ```ts
 * const tree = new ScriptTree('build-booking-history.ts', 'booking-history.json.gz');
 * await tree.run(archive, csvFolder, etag);
 * expect(tree.readJson()).toEqual(…);
 * ```
 * @module tests/scripts/script-tree
 */

import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { crc32, deflateRawSync, gunzipSync } from 'node:zlib';
import { vi } from 'vitest';
// The scripts load these too. Here they are loaded before the first test's time starts.
import '@cyanheads/mcp-ts-core';
import '@cyanheads/mcp-ts-core/errors';
import { tempDir } from '../fixtures/temp-dir.js';
import type { ZipMember } from '../fixtures/zip-archive.js';

const REPOSITORY = fileURLToPath(new URL('../../', import.meta.url));

export class ScriptTree {
  /** The file the script writes. */
  readonly output: string;
  readonly #assets: string;
  readonly #script: string;

  /**
   * @param script - File name under `scripts/`.
   * @param output - File name it writes under `assets/`.
   */
  constructor(script: string, output: string) {
    const root = tempDir();
    this.#assets = join(root, 'assets');
    this.output = join(this.#assets, output);
    this.#script = join(root, 'scripts', script);
    mkdirSync(this.#assets);
    mkdirSync(join(root, 'scripts'));
    for (const name of [script, '_deterministic-gzip.ts']) {
      const source = readFileSync(join(REPOSITORY, 'scripts', name), 'utf8');
      const copy = source.replaceAll("'../src/", `'${REPOSITORY}src/`);
      writeFileSync(join(root, 'scripts', name), copy);
    }
  }

  /**
   * Runs the script in this process.
   *
   * @returns What it printed.
   * @throws Whatever ends the script.
   */
  async run(...args: string[]): Promise<string> {
    const { argv } = process;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    process.argv = [...argv.slice(0, 1), this.#script, ...args];
    vi.resetModules();
    try {
      await import(/* @vite-ignore */ this.#script);
      return log.mock.calls.flat().join('\n');
    } finally {
      process.argv = argv;
      log.mockRestore();
    }
  }

  /** Runs the script as its usage line says, with `bun run` in a process of its own. */
  spawn(...args: string[]): Promise<{ stderr: string; stdout: string }> {
    const bun = process.versions.bun ? process.execPath : 'bun';
    return promisify(execFile)(bun, ['run', this.#script, ...args], {
      cwd: join(this.#assets, '..'),
    });
  }

  /** What `assets/` holds. */
  files(): string[] {
    return readdirSync(this.#assets);
  }

  readJson(): unknown {
    return JSON.parse(gunzipSync(readFileSync(this.output)).toString('utf8'));
  }
}

/** A member the way common packers store one, which `zipArchive` leaves to its caller. */
export function deflated(name: string, content: Buffer | string): ZipMember {
  const data = typeof content === 'string' ? Buffer.from(content) : content;
  return {
    name,
    data: deflateRawSync(data),
    method: 8,
    crc32: crc32(data),
    unpackedBytes: data.length,
  };
}

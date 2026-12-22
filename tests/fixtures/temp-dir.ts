/**
 * @fileoverview Temporary folders for tests that need a real filesystem. They
 * are removed when the importing test file ends.
 * @module tests/fixtures/temp-dir
 */

import { chmodSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

const created: string[] = [];

afterAll(() => {
  for (const dir of created.splice(0)) {
    chmodSync(dir, 0o700); // a test may have made it read-only
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Creates an empty folder and returns its absolute path. */
export function tempDir(): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'us-recreationgov-test-'));
  created.push(dir);
  return dir;
}

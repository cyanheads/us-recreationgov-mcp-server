/**
 * @fileoverview Finds and opens the generation `current.json` names. Readers,
 * the builder, and the scheduler share this one test of whether a directory can
 * be served, so a damaged one is rebuilt instead of being taken for current.
 * @module services/directory/generation
 */

import { join } from 'node:path';
import { type CurrentGeneration, readCurrent } from './current-files.js';
import { openReadOnly, type ReadHandle } from './read-only-handle.js';

/** A generation open for reading; whoever opened it closes the handle. */
export interface OpenGeneration {
  current: CurrentGeneration;
  handle: ReadHandle;
}

/** Both drivers name every failure to open or read a file this way. */
function isSqliteError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.startsWith('SQLITE_');
}

/**
 * Whether an open file can be read as a directory. SQLite reads nothing until
 * the first query, so opening a damaged file succeeds. A sound one can stop
 * answering too: on macOS, Bun's SQLite refuses a file deleted while it is open.
 */
export function answersReads(handle: ReadHandle): boolean {
  try {
    handle.prepare("SELECT value FROM meta WHERE key = 'etag'").get();
    return true;
  } catch (error) {
    if (isSqliteError(error)) return false;
    throw error;
  }
}

/**
 * Opens the current generation. Undefined before the first build, and when
 * `current.json` or the file it names is missing or damaged, as after a cache
 * cleanup.
 */
export async function openGeneration(dir: string): Promise<OpenGeneration | undefined> {
  const current = await readCurrent(dir);
  if (!current) return;
  let handle: ReadHandle;
  try {
    handle = await openReadOnly(join(dir, current.file));
  } catch (error) {
    if (isSqliteError(error)) return;
    throw error;
  }
  if (answersReads(handle)) return { current, handle };
  handle.close();
  return;
}

/** The current generation's description, when it can be served. */
export async function findGeneration(dir: string): Promise<CurrentGeneration | undefined> {
  const generation = await openGeneration(dir);
  generation?.handle.close();
  return generation?.current;
}

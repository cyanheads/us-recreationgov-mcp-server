/**
 * @fileoverview The two pointer files beside the generations: `current.json`
 * names the generation in use and `listed.json` holds the page lists. They are
 * files rather than rows in `control.db` so that readers work on a read-only
 * mount. Each is replaced by a rename, so a reader sees one version whole.
 * @module services/directory/current-files
 */

import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from '@cyanheads/mcp-ts-core';
import { SCHEMA_VERSION } from './schema.js';

const GENERATION_FILE = /^directory-[\w-]+\.db$/;

const CountsSchema = z.object({
  areas: z.int(),
  campgrounds: z.int(),
  campgroundsWithoutCoordinates: z.int(),
  campgroundsWithoutSites: z.int(),
  campsites: z.int(),
  entriesWithoutFacility: z.int(),
  facilities: z.int(),
  facilitiesWithoutAgency: z.int(),
  facilitiesWithoutState: z.int(),
  managementSites: z.int(),
  permitEntries: z.int(),
  tours: z.int(),
});

const CurrentSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  /** File name of the generation, in the same folder. */
  file: z.string().regex(GENERATION_FILE),
  etag: z.string(),
  exportDate: z.iso.date(),
  builtAt: z.iso.datetime(),
  counts: CountsSchema,
  /** Rows per export member, which the next build compares its own against. */
  memberRows: z.record(z.string(), z.int()),
});
/** `current.json`: the generation readers use. */
export type CurrentGeneration = z.infer<typeof CurrentSchema>;
/** What `current.json` holds in every schema version. */
const AnyVersionSchema = CurrentSchema.pick({ file: true }).extend({ schemaVersion: z.int() });

const ListedFileSchema = z.object({
  /** When the file was last read, whether or not its set was accepted. */
  checkedAt: z.iso.datetime(),
  /** When the set in `paths` was read. */
  readAt: z.iso.datetime(),
  /** Site-relative page paths. A record's ID is the last segment. */
  paths: z.array(z.string()),
  /** Entry count of a much smaller set held back on the last check. */
  heldCount: z.int().optional(),
});
/** One sitemap file's stored set. */
export type ListedFile = z.infer<typeof ListedFileSchema>;

const ListedSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  /** Every sitemap file the last index named, skipped types left out. */
  expected: z.array(z.string()),
  /** Stored sets by sitemap path, only for files in `expected`. */
  files: z.record(z.string(), ListedFileSchema),
});
/** `listed.json`: which records have a page, one set per sitemap file. */
export type ListedPages = z.infer<typeof ListedSchema>;

/** This schema version's folder inside the mirror directory. */
export function versionDir(mirrorDir: string): string {
  return join(mirrorDir, `v${SCHEMA_VERSION}`);
}

/**
 * What a build that was killed leaves: its unfinished database, with SQLite's
 * own files beside it, and the temporary copy of its pointer.
 */
const BUILD_LEFTOVER =
  /^(?:directory-[\w-]+\.db\.partial-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?:-(?:journal|shm|wal))?|current\.json\.\d+\.tmp)$/;
/** The rest of what a version's folder holds, generations aside. */
const FIXED_FILE =
  /^(?:control\.db(?:-(?:journal|shm|wal))?|current\.json|listed\.json(?:\.\d+\.tmp)?)$/;

export const isGenerationFile = (name: string) => GENERATION_FILE.test(name);
export const isBuildLeftover = (name: string) => BUILD_LEFTOVER.test(name);
/** Whether this server gives a file in a version's folder this name. */
export const isOwnFile = (name: string) =>
  isGenerationFile(name) || isBuildLeftover(name) || FIXED_FILE.test(name);

export const currentFile = (dir: string) => join(dir, 'current.json');
export const listedFile = (dir: string) => join(dir, 'listed.json');

/** Whether an error says the file isn't there, or that its folder isn't one. */
export function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** A damaged file reads as a missing one, since the next build or pass replaces either. */
async function readJson<T>(file: string, schema: z.ZodType<T>): Promise<T | undefined> {
  try {
    return schema.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch (error) {
    if (isMissing(error) || error instanceof SyntaxError || error instanceof z.ZodError) return;
    throw error;
  }
}

/** The current generation, or undefined before the first build. */
export function readCurrent(dir: string): Promise<CurrentGeneration | undefined> {
  return readJson(currentFile(dir), CurrentSchema);
}

/** Whether a folder is this server's, going by a pointer in it for the schema version it is named after. */
export async function isVersionDir(dir: string): Promise<boolean> {
  const pointer = await readJson(currentFile(dir), AnyVersionSchema);
  return pointer !== undefined && basename(dir) === `v${pointer.schemaVersion}`;
}

/** The stored page lists, or undefined before the first sitemap file was read. */
export function readListed(dir: string): Promise<ListedPages | undefined> {
  return readJson(listedFile(dir), ListedSchema);
}

/** Changes whenever the file is replaced; undefined while it doesn't exist. */
export async function fileVersion(file: string): Promise<string | undefined> {
  try {
    const { ino, mtimeMs, size } = await stat(file);
    return `${ino}:${mtimeMs}:${size}`;
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
}

/** Forces a file's contents to disk. */
export function syncFile(file: string): void {
  const descriptor = openSync(file, 'r+');
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/** Replaces a JSON file in one step. Synchronous, so it can run inside a lease check. */
function replaceJson(file: string, value: unknown): void {
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value));
    syncFile(temporary);
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/**
 * Points readers at a generation.
 *
 * @throws {z.ZodError} When readers would refuse the pointer; the last one stays then.
 */
export function writeCurrent(dir: string, current: CurrentGeneration): void {
  replaceJson(currentFile(dir), CurrentSchema.parse(current));
}

/** Replaces the stored page lists. */
export function writeListed(dir: string, listed: ListedPages): void {
  replaceJson(listedFile(dir), listed);
}

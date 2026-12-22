/**
 * @fileoverview Tests for the pointer files: replaced whole, never followed when
 * damaged, and separate per schema version.
 * @module tests/services/directory/current-files.test
 */

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type CurrentGeneration,
  currentFile,
  fileVersion,
  type ListedPages,
  listedFile,
  readCurrent,
  readListed,
  versionDir,
  writeCurrent,
  writeListed,
} from '@/services/directory/current-files.js';
import { SCHEMA_VERSION } from '@/services/directory/schema.js';
import { tempDir } from '../../fixtures/temp-dir.js';

const current: CurrentGeneration = {
  schemaVersion: SCHEMA_VERSION,
  file: 'directory-dea2e883.db',
  etag: '"dea2e883"',
  exportDate: '2026-12-21',
  builtAt: '2026-12-22T06:00:00.000Z',
  counts: {
    areas: 1,
    campgrounds: 1,
    campgroundsWithoutCoordinates: 0,
    campgroundsWithoutSites: 0,
    campsites: 2,
    entriesWithoutFacility: 0,
    facilities: 3,
    facilitiesWithoutAgency: 0,
    facilitiesWithoutState: 0,
    managementSites: 0,
    permitEntries: 0,
    tours: 0,
  },
  memberRows: { Facilities: 3, Campsites: 2 },
};
const listed: ListedPages = {
  schemaVersion: SCHEMA_VERSION,
  expected: ['/sitemaps/permit.xml.gz', '/sitemaps/tour.xml.gz'],
  files: {
    '/sitemaps/permit.xml.gz': {
      checkedAt: '2026-12-22T06:00:00.000Z',
      readAt: '2026-12-21T06:00:00.000Z',
      paths: ['/permits/233273'],
      heldCount: 1,
    },
  },
};

let dir: string;
beforeEach(() => {
  dir = tempDir();
});

describe('pointer files', () => {
  it('are undefined before the first build', async () => {
    expect(await readCurrent(dir)).toBeUndefined();
    expect(await readListed(join(dir, 'missing'))).toBeUndefined();
    expect(await fileVersion(currentFile(dir))).toBeUndefined();
  });

  it('read back as written', async () => {
    writeCurrent(dir, current);
    writeListed(dir, listed);
    expect(await readCurrent(dir)).toEqual(current);
    expect(await readListed(dir)).toEqual(listed);
    expect(readdirSync(dir).sort()).toEqual(['current.json', 'listed.json']);
  });

  it('change version when replaced, and only then', async () => {
    writeCurrent(dir, current);
    const before = await fileVersion(currentFile(dir));
    expect(await fileVersion(currentFile(dir))).toBe(before);
    writeCurrent(dir, current);
    expect(await fileVersion(currentFile(dir))).not.toBe(before);
  });

  it('survive a writer that fails, which leaves nothing behind', async () => {
    writeListed(dir, listed);
    const unwritable = { ...listed, files: 1n } as unknown as ListedPages;
    expect(() => writeListed(dir, unwritable)).toThrow(TypeError);
    expect(await readListed(dir)).toEqual(listed);
    expect(readdirSync(dir)).toEqual(['listed.json']);
  });

  it.each([
    ['a file its reader would refuse', { file: 'directory-.db' }],
    ['a date its reader would refuse', { exportDate: '+010000-01-01' }],
  ])('are not replaced by one that names %s', async (_what, change) => {
    writeCurrent(dir, current);
    expect(() => writeCurrent(dir, { ...current, ...change })).toThrow();
    expect(await readCurrent(dir)).toEqual(current);
    expect(readdirSync(dir)).toEqual(['current.json']);
  });

  it('ignore what a killed writer left half done', async () => {
    writeCurrent(dir, current);
    writeFileSync(`${currentFile(dir)}.4242.tmp`, '{"schemaVersion":');
    expect(await readCurrent(dir)).toEqual(current);
  });

  it('read as missing when half written, so the next build replaces them', async () => {
    writeCurrent(dir, current);
    const text = readFileSync(currentFile(dir), 'utf8');
    for (const torn of ['', text.slice(0, text.length / 2)]) {
      writeFileSync(currentFile(dir), torn);
      expect(await readCurrent(dir)).toBeUndefined();
    }
    writeCurrent(dir, current);
    expect(await readCurrent(dir)).toEqual(current);
    writeFileSync(listedFile(dir), '{"expected":[]');
    expect(await readListed(dir)).toBeUndefined();
  });

  it.each([
    ['a path out of the folder', { file: '../directory-1.db' }],
    ['an absolute path', { file: '/etc/passwd' }],
    ['a partial file', { file: 'directory-dea2e883.db.partial-1' }],
    ['another schema version', { schemaVersion: SCHEMA_VERSION + 1 }],
    ['no ETag', { etag: undefined }],
    ['a date it cannot use', { exportDate: 'Monday' }],
  ])('are never followed to %s', async (_what, change) => {
    writeFileSync(currentFile(dir), JSON.stringify({ ...current, ...change }));
    expect(await readCurrent(dir)).toBeUndefined();
  });

  it('report a folder that cannot be read instead of calling them missing', async () => {
    mkdirSync(currentFile(dir));
    await expect(readCurrent(dir)).rejects.toMatchObject({ code: 'EISDIR' });
  });

  it('live in one folder per schema version, so two versions share a cache', async () => {
    const mine = versionDir(dir);
    expect(mine).toBe(join(dir, `v${SCHEMA_VERSION}`));
    const other = join(dir, `v${SCHEMA_VERSION + 1}`);
    mkdirSync(mine);
    mkdirSync(other);
    writeFileSync(currentFile(other), '{"schemaVersion":"theirs"}');
    writeCurrent(mine, current);
    expect(await readCurrent(mine)).toEqual(current);
    expect(readFileSync(currentFile(other), 'utf8')).toBe('{"schemaVersion":"theirs"}');
  });
});

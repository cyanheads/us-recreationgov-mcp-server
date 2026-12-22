/**
 * @fileoverview Tests for opening a finished generation to read. Run them under
 * Node and Bun: each uses its own SQLite driver.
 * @module tests/services/directory/read-only-handle.test
 */

import { chmodSync, copyFileSync, existsSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { readCurrent, writeCurrent } from '@/services/directory/current-files.js';
import { openReadOnly } from '@/services/directory/read-only-handle.js';
import { buildFixtureDirectory, type FixtureDirectory } from '../../fixtures/export-fixture.js';
import { tempDir } from '../../fixtures/temp-dir.js';

const NAME_BY_ID = 'SELECT name FROM facility WHERE id = ?';

describe('openReadOnly', () => {
  let built: FixtureDirectory;
  beforeAll(async () => {
    built = await buildFixtureDirectory(tempDir());
  });

  it('answers with rows, one row, or nothing', async () => {
    const handle = await openReadOnly(built.file);
    expect(handle.prepare(NAME_BY_ID).get('10207636')).toEqual({ name: 'Look Rock Campground' });
    expect(handle.prepare(NAME_BY_ID).get('missing')).toBeUndefined();
    const states = handle.prepare<{ state: string }>(
      'SELECT state FROM facility_state WHERE facility_id = ? ORDER BY state',
    );
    expect(states.all('238992').map(({ state }) => state)).toEqual(['ID', 'UT', 'WY']);
    expect([...states.iterate('238992')]).toHaveLength(3);
    expect(states.all('missing')).toEqual([]);
    handle.close();
  });

  it('binds whole numbers as integers and others as they are', async () => {
    const handle = await openReadOnly(built.file);
    const typeOf = handle.prepare<{ type: string }>('SELECT typeof(?) AS type');
    expect([5, 0.5, 'x', null].map((value) => typeOf.get(value)?.type)).toEqual([
      'integer',
      'real',
      'text',
      'null',
    ]);
    handle.close();
  });

  it('cannot write', async () => {
    const handle = await openReadOnly(built.file);
    expect(() => handle.prepare("DELETE FROM facility WHERE id = '1'").all()).toThrow();
    handle.close();
  });

  it('does not create a file that is missing', async () => {
    const missing = join(built.dir, 'directory-none.db');
    await expect(openReadOnly(missing)).rejects.toThrow();
    expect(existsSync(missing)).toBe(false);
  });

  it('reads from a folder nobody can write, and leaves no file beside the generation', async () => {
    const mirror = tempDir();
    const { dir, file } = await buildFixtureDirectory(mirror);
    chmodSync(file, 0o400);
    chmodSync(dir, 0o500);
    try {
      expect((await readCurrent(dir))?.counts.facilities).toBe(22);
      const handle = await openReadOnly(file);
      expect(handle.prepare(NAME_BY_ID).get('232147')).toEqual({ name: 'PINEGROVE' });
      handle.close();
      expect(readdirSync(dir).sort()).toEqual(['current.json', 'directory-0f1e2d3c.db']);
    } finally {
      chmodSync(dir, 0o700);
    }
  });

  it('keeps answering from an open generation after the next one is published', async () => {
    const { current, dir, file } = await buildFixtureDirectory(tempDir());
    const old = await openReadOnly(file);
    const next = await buildFixtureDirectory(tempDir(), {
      Facilities: (csv) => csv.replace('Look Rock Campground', 'Look Rock (renamed)'),
    });
    copyFileSync(next.file, join(dir, 'directory-next.db.partial-1'));
    renameSync(join(dir, 'directory-next.db.partial-1'), join(dir, 'directory-next.db'));
    writeCurrent(dir, { ...current, file: 'directory-next.db' });

    expect(old.prepare(NAME_BY_ID).get('10207636')).toEqual({ name: 'Look Rock Campground' });
    const fresh = await openReadOnly(join(dir, (await readCurrent(dir))?.file ?? ''));
    expect(fresh.prepare(NAME_BY_ID).get('10207636')).toEqual({ name: 'Look Rock (renamed)' });
    old.close();
    fresh.close();
  });
});

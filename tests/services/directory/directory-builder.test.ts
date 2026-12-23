/**
 * @fileoverview Tests for building and publishing generations: what a build
 * asks the host for, which exports it refuses, how a shrunken one is let in,
 * what stays in the folder, and how a build ends that is stopped, overtaken, or
 * cut off. Only the host and the clock are fake.
 * @module tests/services/directory/directory-builder.test
 */

import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
  rmSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  type CurrentGeneration,
  currentFile,
  fileVersion,
} from '@/services/directory/current-files.js';
import { MINIMUM_ROWS } from '@/services/directory/directory-builder.js';
import type { ExportTable } from '@/services/directory/export-tables.js';
import { EXPORT_URL } from '@/services/directory/export-zip.js';
import { openReadOnly } from '@/services/directory/read-only-handle.js';
import { SCHEMA_VERSION } from '@/services/directory/schema.js';
import { BuildBench, DAY, HOUR, MINUTE, START } from '../../fixtures/build-bench.js';
import {
  type FixtureTable,
  fixtureMembers,
  fixtureZip,
  smallMembers,
} from '../../fixtures/export-fixture.js';
import { EXPORT_ETAG, type ExportHostOptions } from '../../fixtures/export-host.js';
import { zipArchive } from '../../fixtures/zip-archive.js';

/** `EXPORT_ETAG` begins `"0f1e2d3c`. */
const FIRST_FILE = 'directory-0f1e2d3c.db';

/** Requests of one whole build: the headers, the central directory, and 18 members. */
const BUILD_REQUESTS = 20;

/** The failure a build ends with, by the reason and the check it carries. */
const failure = (reason: string, check?: string) =>
  expect.objectContaining({
    data: expect.objectContaining({ reason, ...(check && { check }) }),
  });

/** How many facilities the published generation holds. */
async function countFacilities(bench: BuildBench): Promise<number | undefined> {
  const handle = await openReadOnly(join(bench.dir, (await bench.current())?.file ?? ''));
  try {
    return handle.prepare<{ n: number }>('SELECT count(*) AS n FROM facility').get()?.n;
  } finally {
    handle.close();
  }
}

/** Something a test waits for from inside an intercepted request. */
function signalOnce() {
  let fire: () => void = () => {};
  const fired = new Promise<void>((resolve) => {
    fire = resolve;
  });
  return { fire, fired };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('a first build', () => {
  it('publishes the export and leaves nothing else in the folder', async () => {
    const bench = await BuildBench.open({ archive: fixtureZip() });
    const { generation, outcome } = await bench.build();
    expect(outcome).toBe('published');
    expect(generation).toMatchObject({
      schemaVersion: SCHEMA_VERSION,
      file: FIRST_FILE,
      etag: EXPORT_ETAG,
      exportDate: '2026-12-21',
      builtAt: '2026-12-22T06:00:00.000Z',
      counts: { areas: 17, facilities: 22, campsites: 208, managementSites: 31, tours: 22 },
      memberRows: { CampsiteAttributes: 3795, PermittedEquipment: 1102, PermitEntrances: 12 },
    });
    expect(await bench.current()).toEqual(generation);
    expect(bench.files()).toEqual(['current.json', FIRST_FILE]);
    expect(await countFacilities(bench)).toBe(22);
    expect(bench.control.job('export')).toEqual({ failures: 0, lastSuccessAt: START });
    expect(bench.control.leaseExpiry('export')).toBeUndefined();
    expect(bench.control.progress('export')).toBeUndefined();
  });

  it('describes itself inside the file too', async () => {
    const bench = await BuildBench.openBuilt();
    const handle = await openReadOnly(join(bench.dir, FIRST_FILE));
    const rows = handle.prepare<{ key: string; value: string }>('SELECT key, value FROM meta');
    const { counts = '', ...rest } = Object.fromEntries(
      rows.all().map(({ key, value }) => [key, value]),
    );
    handle.close();
    expect(rest).toEqual({
      schema_version: String(SCHEMA_VERSION),
      etag: EXPORT_ETAG,
      export_date: '2026-12-21',
    });
    expect(JSON.parse(counts)).toEqual((await bench.current())?.counts);
  });

  it('asks for the 18 members it reads and never for photos, events, or member tours', async () => {
    const members = fixtureMembers();
    const archive = fixtureZip(members);
    const bench = await BuildBench.open({ archive });
    await bench.build();
    const [head, tail, ...reads] = bench.host.requests;
    expect(head?.method).toBe('HEAD');
    expect(tail?.range).toEqual({ first: archive.length - 64 * 1024, last: archive.length - 1 });
    expect(reads).toHaveLength(18);
    for (const table of ['Media', 'Events', 'MemberTours'] as const) {
      const start = archive.indexOf(members.get(table) as string);
      const over = reads.filter(
        ({ range }) => range && range.first <= start && start <= range.last,
      );
      expect(over, table).toEqual([]);
    }
    for (const { headers, method, url } of bench.host.requests) {
      expect(url.href).toBe(EXPORT_URL);
      expect([...headers.values()].join('\n')).not.toContain('@');
      expect(headers.get('if-match')).toBe(method === 'HEAD' ? null : EXPORT_ETAG);
    }
  });

  it('says what it downloads and where to', async () => {
    const bench = await BuildBench.open();
    await bench.build();
    expect(bench.logged).toEqual([
      {
        level: 'notice',
        message: `Downloading 0 MB of the Recreation.gov export of 2026-12-21 into ${bench.dir}.`,
        details: undefined,
      },
    ]);
  });

  it('shows other processes how far it is', async () => {
    const members = fixtureMembers();
    const unread: FixtureTable[] = ['Media', 'Events', 'MemberTours'];
    const bytesTotal = [...members]
      .filter(([table]) => !unread.includes(table))
      .reduce((sum, [, csv]) => sum + Buffer.byteLength(csv), 0);
    const seen: number[] = [];
    const bench = await BuildBench.open({
      archive: fixtureZip(members),
      intercept: ({ range }) => {
        if (range) bench.now += 1000;
        const progress = bench.control.progress('export');
        if (progress) {
          const startedAt = START + 1000; // the directory at the archive's end is read first
          expect(progress).toMatchObject({ phase: 'downloading', bytesTotal, startedAt });
          seen.push(progress.bytesDone);
        }
        return;
      },
    });
    const record = vi.spyOn(bench.control, 'recordProgress');
    await bench.build();
    expect(seen).toHaveLength(18);
    expect(seen[0]).toBe(0);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen.at(-1)).toBeGreaterThan(bytesTotal / 2);
    expect(record.mock.calls.slice(-2).map(([, progress]) => progress)).toMatchObject([
      { phase: 'loading', bytesDone: bytesTotal },
      { phase: 'indexing', bytesDone: bytesTotal },
    ]);
  });

  it('writes its progress at most once a second', async () => {
    const bench = await BuildBench.open();
    const record = vi.spyOn(bench.control, 'recordProgress');
    await bench.build();
    // The clock stands still, so only the start and the two later phases are left.
    expect(record.mock.calls.map(([, { phase }]) => phase)).toEqual([
      'downloading',
      'loading',
      'indexing',
    ]);
  });
});

describe('a later build', () => {
  it('ends at the unchanged ETag, however soon it follows', async () => {
    const bench = await BuildBench.openBuilt();
    const version = await fileVersion(currentFile(bench.dir));
    bench.now += 1;
    const { generation, outcome } = await bench.build();
    expect(outcome).toBe('unchanged');
    expect(generation).toEqual(await bench.current());
    expect(bench.host.requests.map(({ method }) => method)).toEqual(['HEAD']);
    expect(bench.host.requests[0]?.headers.get('if-none-match')).toBe(EXPORT_ETAG);
    expect(await fileVersion(currentFile(bench.dir))).toBe(version);
    expect(bench.control.job('export').lastSuccessAt).toBe(START + 1);
  });

  it('puts a new export in place of the last one', async () => {
    const bench = await BuildBench.openBuilt();
    bench.publish('"day-2"', { Facilities: 11 });
    bench.now += DAY;
    const { generation, outcome } = await bench.build();
    expect(outcome).toBe('published');
    expect(generation).toMatchObject({ file: 'directory-day-2.db', etag: '"day-2"' });
    expect(await countFacilities(bench)).toBe(11);
  });

  it.each([
    ['is missing', (file: string) => rmSync(file)],
    ['was cut short', (file: string) => truncateSync(file, 5000)],
    ['is something else', (file: string) => writeFileSync(file, 'x'.repeat(8192))],
  ])('downloads the same export again when its file %s', async (_what, damage) => {
    const bench = await BuildBench.openBuilt();
    damage(join(bench.dir, FIRST_FILE));
    expect((await bench.build()).outcome).toBe('published');
    expect(bench.host.requests[0]?.headers.has('if-none-match')).toBe(false);
    expect(await countFacilities(bench)).toBe(10);
  });

  it.each([
    ['is damaged', () => `{"schemaVersion":${SCHEMA_VERSION},`],
    [
      'names a file that is not there',
      (current: CurrentGeneration) => JSON.stringify({ ...current, file: 'directory-gone.db' }),
    ],
  ])('downloads the same export again when its pointer %s', async (_what, damaged) => {
    const bench = await BuildBench.openBuilt();
    writeFileSync(currentFile(bench.dir), damaged((await bench.current()) as CurrentGeneration));
    expect((await bench.build()).outcome).toBe('published');
    expect((await bench.current())?.file).toBe(FIRST_FILE);
  });
});

describe('a generation’s name', () => {
  it.each([
    ['is the start of the ETag', '"d41d8cd98f00b204e9800998ecf8427e-12"', 'directory-d41d8cd9.db'],
    ['leaves out what a file name can’t hold', '"a/../b:c d\u00e9_-"', 'directory-abcd_-.db'],
  ])('%s', async (_what, etag, file) => {
    const bench = await BuildBench.openBuilt();
    bench.publish(etag);
    expect((await bench.build()).generation).toMatchObject({ etag, file });
    expect((await bench.build()).outcome).toBe('unchanged');
  });

  it('is made up for an ETag without a letter or digit, and stays the same', async () => {
    const bench = await BuildBench.openBuilt();
    const files: (string | undefined)[] = [];
    for (const etag of ['"+/="', '""', '"+/="']) {
      bench.publish(etag);
      expect((await bench.build()).outcome).toBe('published');
      const current = await bench.current();
      expect(current?.etag).toBe(etag);
      expect(current?.file).toMatch(/^directory-[\da-f]{8}\.db$/);
      expect(await countFacilities(bench)).toBe(10);
      expect((await bench.build()).outcome).toBe('unchanged');
      files.push(current?.file);
    }
    expect(files[2]).toBe(files[0]);
    expect(files[1]).not.toBe(files[0]);
  });
});

describe('an export replaced while it is read', () => {
  it('is started over from its new version', async () => {
    const bench = await BuildBench.open({
      intercept: (_request, index) => {
        if (index === 9) bench.publish('"day-2"', { Facilities: 12 });
        return;
      },
    });
    const { generation } = await bench.build();
    expect(generation.etag).toBe('"day-2"');
    expect(await countFacilities(bench)).toBe(12);
    expect(bench.files()).toEqual(['current.json', 'directory-day-2.db']);
    expect(bench.host.requests.filter(({ method }) => method === 'HEAD')).toHaveLength(2);
    expect(bench.logged.map(({ message }) => message)).toContain(
      'The export was replaced during the download; starting over.',
    );
  });

  it('is given up on after two restarts, and is not held against that export', async () => {
    let version = 0;
    const bench = await BuildBench.open({
      intercept: ({ method }, index) => {
        if (method === 'GET' && index % 4 === 3) bench.publish(`"v${++version}"`);
        return;
      },
    });
    await expect(bench.build()).rejects.toEqual(failure('export_changed'));
    expect(bench.host.requests.filter(({ method }) => method === 'HEAD')).toHaveLength(3);
    expect(bench.files()).toEqual([]);
    expect(bench.control.job('export')).toEqual({
      failures: 1,
      lastError: 'The export was replaced while it was being read.',
      lastFailureAt: START,
      nextAttemptAt: START + 15 * MINUTE,
    });
  });
});

describe('an export that is refused', () => {
  /** The small export with one table's text changed. */
  const edited = (table: FixtureTable, edit: (csv: string) => string): Buffer => {
    const members = smallMembers();
    return fixtureZip(members.set(table, edit(members.get(table) as string)));
  };
  /** The small export with one member packed differently, or left out. */
  const repacked = (table: FixtureTable, changes: object | undefined): Buffer =>
    zipArchive(
      [...smallMembers()].flatMap(([name, data]) => {
        const member = { name: `${name}_API_v1.csv`, data };
        if (name !== table) return [member];
        return changes ? [{ ...member, ...changes }] : [];
      }),
    );
  const repeatLastRow = (csv: string, times: number) =>
    `${csv}${`${csv.trimEnd().split('\n').at(-1)}\n`.repeat(times)}`;

  it.each([
    ['lacks a member', 'missing_member', () => repacked('Tours', undefined)],
    ['has an empty member', 'missing_column', () => edited('Links', () => '')],
    [
      'lacks a column',
      'missing_column',
      () => edited('Tours', (csv) => csv.replace('TourDuration', 'Minutes')),
    ],
    [
      'has a row with a field too few',
      'field_count',
      () => edited('RecAreaFacilities', (csv) => `${csv}a0\n`),
    ],
    [
      'has a row with a field too many',
      'field_count',
      () => edited('RecAreaFacilities', (csv) => `${csv}a0,f0,x\n`),
    ],
    [
      'repeats the ID of 11 campsites',
      'repeated_key',
      () => edited('Campsites', (csv) => repeatLastRow(csv, 11)),
    ],
    [
      'has 1 of 10 campsites without a facility',
      'orphan_campsites',
      () => edited('Campsites', (csv) => csv.replace('s1,f0', 's1,gone')),
    ],
    ['declares 800 MB', 'too_large', () => repacked('Links', { unpackedBytes: 800_000_000 })],
    ['has a compressed member', 'unsupported_member', () => repacked('Links', { method: 8 })],
    ['has an encrypted member', 'unsupported_member', () => repacked('Links', { flags: 9 })],
  ])('because it %s', async (_what, check, archive) => {
    const bench = await BuildBench.openBuilt();
    const before = await bench.current();
    bench.host.publish(archive(), '"bad"');
    bench.now += DAY;
    const error = await bench.build().catch((caught: unknown) => caught);
    expect(error).toEqual(failure('export_rejected', check));
    // The last directory still serves, and nothing of the bad one is left.
    expect(await bench.current()).toEqual(before);
    expect(bench.files()).toEqual(['current.json', FIRST_FILE]);
    expect(bench.control.job('export')).toEqual({
      failures: 1,
      lastError: (error as Error).message,
      lastFailureAt: bench.now,
      lastSuccessAt: START,
      nextAttemptAt: bench.now + 15 * MINUTE,
      rejection: { etag: '"bad"', reason: (error as Error).message },
    });
    // Trying again costs one HEAD, not a download.
    const downloads = bench.downloads();
    await expect(bench.build()).rejects.toEqual(failure('export_rejected'));
    expect(bench.downloads()).toBe(downloads);
  });

  it('for its size before a member is asked for, whatever an operator accepts', async () => {
    const archive = repacked('OrgEntities', { unpackedBytes: 3_999_900_000 });
    const bench = await BuildBench.open({ archive });
    await expect(bench.build({ acceptShrink: true })).rejects.toMatchObject({
      message:
        'The tables to read come to 4000 MB, and this server reads at most 700. The export of 2026-12-21 held 171.',
      data: { check: 'too_large' },
    });
    expect(bench.host.requests.map(({ method }) => method)).toEqual(['HEAD', 'GET']);
    expect(bench.files()).toEqual([]);
  });

  it.each([
    ['a member fails its checksum', () => repacked('Links', { crc32: 1 })],
    ['a member is 600 MB shorter than declared', () => repacked('Links', { unpackedBytes: 6e8 })],
    ['a quote never closes', () => edited('Links', (csv) => `${csv}"open`)],
  ])('because %s, and is downloaded again next time', async (_what, archive) => {
    const bench = await BuildBench.openBuilt();
    bench.host.publish(archive(), '"bad"');
    await expect(bench.build()).rejects.toEqual(failure('export_corrupt'));
    expect(bench.files()).toEqual(['current.json', FIRST_FILE]);
    expect(bench.control.job('export')).not.toHaveProperty('rejection');
    bench.publish('"bad"');
    expect((await bench.build()).outcome).toBe('published');
  });

  it('when the host sends the whole file instead of a range, without reading it', async () => {
    let wasRead = false;
    const pull = () => {
      wasRead = true;
    };
    const bench = await BuildBench.openBuilt({
      intercept: ({ range }) =>
        range && new Response(new ReadableStream({ pull }, { highWaterMark: 0 }), { status: 200 }),
    });
    bench.publish('"day-2"');
    await expect(bench.build()).rejects.toEqual(failure('range_ignored'));
    expect(wasRead).toBe(false);
    expect(bench.files()).toEqual(['current.json', FIRST_FILE]);
  });

  it('on a first build with a row too few', async () => {
    const bench = await BuildBench.open();
    await expect(bench.build({ minimumRows: { Facilities: 11 } })).rejects.toEqual(
      failure('export_rejected', 'too_small'),
    );
    expect(bench.control.job('export').lastError).toBe(
      'The export holds 10 rows of Facilities, and a complete one has at least 11. If that is right, run us-recreationgov-build --accept-shrink.',
    );
    expect(bench.files()).toEqual([]);
    const other = await BuildBench.open();
    expect((await other.build({ minimumRows: { Facilities: 10 } })).outcome).toBe('published');
  });

  it('with a table that has a header and no rows, on a first build and on a later one', async () => {
    const bench = await BuildBench.open();
    bench.publish('"day-1"', { Organizations: 0 });
    await expect(bench.build()).rejects.toEqual(failure('export_rejected', 'too_small'));
    const later = await BuildBench.openBuilt();
    later.publish('"day-2"', { Organizations: 0 });
    await expect(later.build()).rejects.toEqual(failure('export_rejected', 'shrunk'));
    expect(later.files()).toEqual(['current.json', FIRST_FILE]);
    expect((await later.build({ acceptShrink: true })).outcome).toBe('published');
  });

  it('on a first build under the real minimums, unless an operator accepts it', async () => {
    expect(MINIMUM_ROWS).toEqual({
      Facilities: 10_000,
      Campsites: 80_000,
      CampsiteAttributes: 1_500_000,
    });
    const bench = await BuildBench.open();
    const real = { minimumRows: MINIMUM_ROWS };
    await expect(bench.build(real)).rejects.toEqual(failure('export_rejected', 'too_small'));
    expect((await bench.build({ ...real, acceptShrink: true })).outcome).toBe('published');
  });
});

describe('an export that shrank', () => {
  /** Every table whose loss marks a broken export. */
  const CORE: ExportTable[] = [
    'OrgEntities',
    'RecAreas',
    'FacilityAddresses',
    'Facilities',
    'RecAreaFacilities',
    'EntityActivities',
    'Links',
    'PermitEntrances',
    'Tours',
    'CampsiteAttributes',
    'PermittedEquipment',
    'Campsites',
  ];
  const refused = failure('export_rejected', 'shrunk');

  it('by a fifth in every core table is taken', async () => {
    const bench = await BuildBench.openBuilt();
    bench.publish('"day-2"', Object.fromEntries(CORE.map((table) => [table, 8])));
    expect((await bench.build()).outcome).toBe('published');
  });

  it.each(CORE)('by more than a fifth in %s is refused', async (table) => {
    const bench = await BuildBench.openBuilt();
    bench.publish('"day-2"', { [table]: 7 });
    await expect(bench.build()).rejects.toEqual(refused);
    expect(bench.control.job('export').lastError).toBe(
      `The export holds 7 rows of ${table}, down from 10. If that is right, run us-recreationgov-build --accept-shrink.`,
    );
    expect((await bench.current())?.etag).toBe(EXPORT_ETAG);
  });

  it('in the tables that hold few rows is taken while a row is left', async () => {
    const bench = await BuildBench.openBuilt();
    bench.publish('"day-2"', { Organizations: 1, PermitEntranceZones: 1, TourAttributes: 1 });
    expect((await bench.build()).outcome).toBe('published');
  });

  it('is let in by an operator, although it was refused before', async () => {
    const bench = await BuildBench.openBuilt();
    bench.publish('"day-2"', { Facilities: 2 });
    bench.now += DAY;
    await expect(bench.build()).rejects.toEqual(refused);
    expect(await countFacilities(bench)).toBe(10);
    const { generation, outcome } = await bench.build({ acceptShrink: true });
    expect(outcome).toBe('published');
    expect(generation).toMatchObject({ etag: '"day-2"', memberRows: { Facilities: 2 } });
    expect(await countFacilities(bench)).toBe(2);
    expect(bench.control.job('export')).toEqual({ failures: 0, lastSuccessAt: bench.now });
    // From here on the smaller export is the measure.
    bench.publish('"day-3"', { Facilities: 2 });
    expect((await bench.build()).outcome).toBe('published');
  });

  it('keeps saying why on every later look, once', async () => {
    const bench = await BuildBench.openBuilt();
    bench.publish('"day-2"', { Facilities: 2 });
    await expect(bench.build()).rejects.toEqual(refused);
    const downloads = bench.downloads();
    const reason = bench.control.job('export').lastError;
    for (let look = 0; look < 3; look++) {
      await expect(bench.build()).rejects.toEqual(failure('export_rejected'));
      expect(bench.control.job('export').lastError).toBe(
        `The export has not changed since it was rejected: ${reason}`,
      );
    }
    expect(bench.downloads()).toBe(downloads);
  });

  it('keeps saying why after an outage in between', async () => {
    let isDown = false;
    const bench = await BuildBench.openBuilt({
      intercept: () => (isDown ? new Response(null, { status: 403 }) : undefined),
    });
    bench.publish('"day-2"', { Facilities: 2 });
    await expect(bench.build()).rejects.toEqual(refused);
    isDown = true;
    await expect(bench.build()).rejects.toEqual(failure('source_unreachable'));
    isDown = false;
    await expect(bench.build()).rejects.toEqual(failure('export_rejected'));
    expect(bench.control.job('export').lastError).toContain('--accept-shrink');
  });

  it('is not downloaded again after a crash in between, and still says why', async () => {
    const bench = await BuildBench.openBuilt();
    bench.publish('"day-2"', { Facilities: 2 });
    await expect(bench.build()).rejects.toEqual(refused);
    const downloads = bench.downloads();
    // What the scheduler records for a child that was killed.
    bench.control.recordFailure('export', 'The export process ended unexpectedly (SIGKILL).');
    await expect(bench.build()).rejects.toEqual(failure('export_rejected'));
    expect(bench.downloads()).toBe(downloads);
    expect(bench.control.job('export').lastError).toContain('2 rows of Facilities, down from 10');
  });

  it('says why it was refused last, when an operator’s try fails another check', async () => {
    const bench = await BuildBench.openBuilt();
    const members = smallMembers({ Facilities: 2 });
    bench.host.publish(fixtureZip(members), '"day-2"');
    await expect(bench.build()).rejects.toEqual(refused);
    members.delete('Tours');
    bench.host.publish(fixtureZip(members), '"day-2"');
    await expect(bench.build({ acceptShrink: true })).rejects.toEqual(
      failure('export_rejected', 'missing_member'),
    );
    await expect(bench.build()).rejects.toEqual(failure('export_rejected'));
    expect(bench.control.job('export').lastError).toBe(
      'The export has not changed since it was rejected: The export has no Tours_API_v1.csv.',
    );
  });

  it('counts once, however often the same export is looked at', async () => {
    const bench = await BuildBench.openBuilt();
    bench.publish('"small-1"', { Links: 1 });
    await expect(bench.build()).rejects.toEqual(refused);
    await expect(bench.build()).rejects.toEqual(failure('export_rejected'));
    expect(bench.control.recordShrink('"small-2"')).toEqual({ accepted: false, seen: 2 });
  });

  describe('on six daily exports in a row', () => {
    /** The six refusals are recorded as their builds record them. */
    const openAfterSix = async (options?: ExportHostOptions) => {
      const bench = await BuildBench.openBuilt(options);
      for (const day of [1, 2, 3, 4, 5, 6]) bench.control.recordShrink(`"small-${day}"`);
      return bench;
    };
    const expectNewCount = async (bench: BuildBench) => {
      bench.publish('"small-7"', { Links: 1 });
      await expect(bench.build()).rejects.toEqual(refused);
    };

    it('is accepted on the seventh, and the next shrink starts a new count', async () => {
      const bench = await openAfterSix();
      bench.publish('"small-7"', { Links: 1 });
      expect((await bench.build()).generation.etag).toBe('"small-7"');
      expect(bench.logged).toContainEqual({
        level: 'warning',
        message: 'Accepting a smaller export after 7 in a row.',
        details: undefined,
      });
      bench.publish('"smaller"', { Links: 0 });
      await expect(bench.build()).rejects.toEqual(refused);
    });

    it('starts a new count after an export of normal size', async () => {
      const bench = await openAfterSix();
      bench.publish('"normal"');
      expect((await bench.build()).outcome).toBe('published');
      await expectNewCount(bench);
    });

    it('starts a new count when the host goes back to the export in use', async () => {
      const bench = await openAfterSix();
      expect((await bench.build()).outcome).toBe('unchanged');
      await expectNewCount(bench);
    });

    /** The same, with a first build that is complete but can't replace the pointer. */
    const openUnpublishable = async () => {
      const bench = await openAfterSix({
        intercept: (_request, index) => {
          if (index === BUILD_REQUESTS - 1) mkdirSync(temporary);
          return;
        },
      });
      const temporary = `${currentFile(bench.dir)}.${process.pid}.tmp`;
      return bench;
    };

    it('starts a new count after an export of normal size that could not be published', async () => {
      const bench = await openUnpublishable();
      bench.publish('"normal"');
      await expect(bench.build()).rejects.toThrow();
      expect((await bench.current())?.etag).toBe(EXPORT_ETAG);
      await expectNewCount(bench);
    });

    it('is still accepted when publishing the seventh fails once', async () => {
      const bench = await openUnpublishable();
      bench.publish('"small-7"', { Links: 1 });
      await expect(bench.build()).rejects.toThrow();
      rmdirSync(`${currentFile(bench.dir)}.${process.pid}.tmp`);
      expect((await bench.build()).generation.etag).toBe('"small-7"');
    });
  });
});

describe('a source that shrank below the minimums before the first build', () => {
  const minimumRows = { Facilities: 11 };
  const refused = failure('export_rejected', 'too_small');

  it('is accepted on the seventh daily export that shows it', async () => {
    const bench = await BuildBench.open();
    for (const day of [1, 2, 3, 4, 5, 6]) {
      bench.publish(`"day-${day}"`);
      await expect(bench.build({ minimumRows })).rejects.toEqual(refused);
      // Later looks at the same export don't count.
      await expect(bench.build({ minimumRows })).rejects.toEqual(failure('export_rejected'));
      bench.now += DAY;
    }
    expect(bench.files()).toEqual([]);
    bench.publish('"day-7"');
    const { generation, outcome } = await bench.build({ minimumRows });
    expect(outcome).toBe('published');
    expect(generation).toMatchObject({ etag: '"day-7"', memberRows: { Facilities: 10 } });
    expect(bench.logged).toContainEqual({
      level: 'warning',
      message: 'Accepting a smaller export after 7 in a row.',
      details: undefined,
    });
    // The count is used up: a later first build, as after a cache cleanup, starts a new one.
    rmSync(currentFile(bench.dir));
    bench.publish('"day-8"');
    await expect(bench.build({ minimumRows })).rejects.toEqual(refused);
  });
});

describe('an export that is broken every day', () => {
  it('never replaces the directory and is downloaded once a day', async () => {
    const bench = await BuildBench.openBuilt();
    const good = await bench.current();
    const members = smallMembers();
    members.delete('Tours');
    for (let day = 1; day <= 8; day++) {
      bench.now += DAY;
      bench.host.publish(fixtureZip(members), `"bad-${day}"`);
      await expect(bench.build()).rejects.toEqual(failure('export_rejected', 'missing_member'));
      await expect(bench.build()).rejects.toEqual(failure('export_rejected'));
    }
    expect(bench.files()).toEqual(['current.json', FIRST_FILE]);
    expect(await bench.current()).toEqual(good);
    expect(bench.downloads()).toBe(8); // the archive's directory, once a day, shows what is missing
    expect(bench.control.job('export')).toMatchObject({
      failures: 16,
      lastSuccessAt: START,
      nextAttemptAt: bench.now + 6 * HOUR,
    });
  });
});

describe('what stays in the folder', () => {
  it('is a replaced generation, until the first check at least an hour later', async () => {
    const bench = await BuildBench.openBuilt();
    bench.now += DAY;
    bench.publish('"day-2"');
    await bench.build();
    const both = ['current.json', FIRST_FILE, 'directory-day-2.db'];
    expect(bench.files()).toEqual(both);
    bench.now += HOUR - 1;
    await bench.build();
    expect(bench.files()).toEqual(both);
    bench.now += 1;
    await bench.build();
    expect(bench.files()).toEqual(['current.json', 'directory-day-2.db']);
  });

  it('counts that hour from the latest publish, for every generation before it', async () => {
    const bench = await BuildBench.openBuilt();
    bench.now += DAY;
    bench.publish('"day-2"');
    await bench.build();
    bench.now += 45 * MINUTE;
    bench.publish('"day-3"');
    await bench.build();
    // The first one was replaced 90 minutes ago, and the second 45.
    bench.now += 45 * MINUTE;
    await bench.build();
    expect(bench.files()).toEqual([
      'current.json',
      FIRST_FILE,
      'directory-day-2.db',
      'directory-day-3.db',
    ]);
    bench.now += 15 * MINUTE;
    await bench.build();
    expect(bench.files()).toEqual(['current.json', 'directory-day-3.db']);
  });

  it('is two generations at most from one day to the next', async () => {
    const bench = await BuildBench.openBuilt();
    for (const day of [2, 3, 4]) {
      bench.now += DAY;
      bench.publish(`"day-${day}"`);
      await bench.build();
      expect(bench.files()).toHaveLength(3);
    }
    expect(bench.files()).toEqual(['current.json', 'directory-day-3.db', 'directory-day-4.db']);
  });

  it('is nothing of a killed build', async () => {
    const bench = await BuildBench.openBuilt();
    const partial = `${FIRST_FILE}.partial-11111111-1111-4111-8111-111111111111`;
    const leftovers = [partial, `${partial}-journal`, `${partial}-wal`, 'current.json.4242.tmp'];
    const others = [
      'directory-notes.txt',
      'directory-my notes.db',
      'directory-a.db.partial-copy',
      'listed.json',
      'listed.json.4242.tmp',
    ];
    for (const name of [...leftovers, ...others]) writeFileSync(join(bench.dir, name), 'x');
    expect((await bench.build()).outcome).toBe('unchanged');
    expect(bench.files()).toEqual(['current.json', FIRST_FILE, ...others].sort());
  });

  it('may be a finished file whose build died before publishing it, which is built again', async () => {
    const bench = await BuildBench.openBuilt();
    bench.now += 30 * MINUTE;
    copyFileSync(join(bench.dir, FIRST_FILE), join(bench.dir, 'directory-day-2.db'));
    bench.publish('"day-2"', { Facilities: 12 });
    expect((await bench.build()).generation.file).toBe('directory-day-2.db');
    expect(await countFacilities(bench)).toBe(12);
  });

  it('is every generation while no pointer names one, since a reader may have it open', async () => {
    const bench = await BuildBench.openBuilt();
    rmSync(currentFile(bench.dir));
    bench.now += DAY;
    bench.publish('"day-2"');
    await bench.build();
    expect(bench.files()).toEqual(['current.json', FIRST_FILE, 'directory-day-2.db']);
    bench.now += DAY;
    await bench.build();
    expect(bench.files()).toEqual(['current.json', 'directory-day-2.db']);
  });

  describe('beside this version’s', () => {
    /** Everything another version may leave: its generations, both pointers, and the control file. */
    const OWN = [
      'control.db',
      'control.db-shm',
      'control.db-wal',
      'current.json',
      'directory-older123.db',
      'directory-theirs01.db',
      'directory-theirs01.db.partial-11111111-1111-4111-8111-111111111111-journal',
      'listed.json',
      'listed.json.4242.tmp',
    ];

    /** The folder of the version that many after this one. */
    const version = (after: number) => `v${SCHEMA_VERSION + after}`;

    /** Makes a folder with those files, whose pointer was last replaced at `publishedAt`. */
    const makeVersion = (
      bench: BuildBench,
      name: string,
      publishedAt: number,
      pointer: unknown = {
        schemaVersion: Number.parseInt(name.slice(1), 10),
        file: 'directory-theirs01.db',
      },
    ): string => {
      const folder = join(bench.mirrorDir, name);
      mkdirSync(folder);
      for (const file of OWN) writeFileSync(join(folder, file), 'x');
      writeFileSync(currentFile(folder), JSON.stringify(pointer));
      utimesSync(currentFile(folder), new Date(publishedAt), new Date(publishedAt));
      return folder;
    };

    it('is another version’s folder, until 30 days after its last publish', async () => {
      const bench = await BuildBench.openBuilt();
      makeVersion(bench, version(-1), START - 30 * DAY - 1000);
      makeVersion(bench, version(1), START - 30 * DAY);
      makeVersion(bench, version(2), START);
      rmSync(currentFile(makeVersion(bench, version(3), START))); // still in its first build
      makeVersion(bench, 'v0-backup', START - 90 * DAY);
      await bench.build();
      expect(readdirSync(bench.mirrorDir).sort()).toEqual([
        'v0-backup',
        ...[0, 1, 2, 3].map(version),
      ]);
      bench.now += 1000;
      await bench.build();
      expect(readdirSync(bench.mirrorDir).sort()).toEqual(['v0-backup', ...[0, 2, 3].map(version)]);
    });

    it('is whatever this server did not write, and the folder with it', async () => {
      const bench = await BuildBench.openBuilt();
      const folder = makeVersion(bench, version(1), START - 31 * DAY);
      mkdirSync(join(folder, 'photos'));
      const others = ['directory-notes.txt', 'notes.db', 'photos/directory-theirs01.db'];
      for (const name of others) writeFileSync(join(folder, name), 'mine');
      expect((await bench.build()).outcome).toBe('unchanged');
      expect(readdirSync(folder, { recursive: true }).sort()).toEqual([
        'directory-notes.txt',
        'notes.db',
        'photos',
        'photos/directory-theirs01.db',
      ]);
    });

    it.each([
      ['an empty pointer', {}],
      [
        'a pointer to a file of another kind',
        { schemaVersion: SCHEMA_VERSION + 1, file: 'photos.zip' },
      ],
      [
        'a pointer for another version',
        { schemaVersion: SCHEMA_VERSION + 2, file: 'directory-theirs01.db' },
      ],
      ['another program’s pointer', { version: '2.0.0', path: '/srv/app' }],
    ])('is a folder with %s, untouched', async (_what, pointer) => {
      const bench = await BuildBench.openBuilt();
      const folder = makeVersion(bench, version(1), START - 90 * DAY, pointer);
      expect((await bench.build()).outcome).toBe('unchanged');
      expect(readdirSync(folder).sort()).toEqual(OWN);
    });

    it('is a folder that can’t be read or emptied, which stops nothing', async () => {
      const bench = await BuildBench.openBuilt();
      const odd = join(bench.mirrorDir, version(1));
      mkdirSync(currentFile(odd), { recursive: true });
      utimesSync(currentFile(odd), new Date(0), new Date(0));
      const kept = makeVersion(bench, version(2), START - 90 * DAY);
      rmSync(join(kept, 'control.db'));
      mkdirSync(join(kept, 'control.db'));
      expect((await bench.build()).outcome).toBe('unchanged');
      expect(existsSync(currentFile(odd))).toBe(true);
      // Its pointer goes last, so a later build knows the folder and tries again.
      expect(existsSync(currentFile(kept))).toBe(true);
      expect(existsSync(join(kept, 'control.db'))).toBe(true);
    });
  });

  it('may be a stray file named like a version, which stops nothing', async () => {
    const bench = await BuildBench.openBuilt();
    writeFileSync(join(bench.mirrorDir, 'v7'), 'a note');
    expect((await bench.build()).outcome).toBe('unchanged');
    expect(existsSync(join(bench.mirrorDir, 'v7'))).toBe(true);
  });

  it('is a replaced generation for longer when the clock ran ahead', async () => {
    const bench = await BuildBench.openBuilt();
    bench.now += 400 * DAY;
    bench.publish('"day-2"');
    await bench.build();
    bench.now = START + 2 * DAY;
    expect((await bench.build()).outcome).toBe('unchanged');
    expect(bench.files()).toEqual(['current.json', FIRST_FILE, 'directory-day-2.db']);
  });
});

describe('a build that does not get to the end', () => {
  it('leaves a lease alone that another process holds, and records nothing', async () => {
    const bench = await BuildBench.openBuilt();
    const other = await bench.otherProcess();
    other.claimLease('export', 'other');
    bench.now += MINUTE;
    await expect(bench.build()).rejects.toEqual(failure('lease_held'));
    expect(bench.host.requests).toEqual([]);
    expect(bench.control.job('export')).toEqual({ failures: 0, lastSuccessAt: START });
    expect(other.leaseExpiry('export')).toBe(START + 2 * MINUTE);
  });

  it('is one of two that start together, and the other publishes', async () => {
    const { mirrorDir } = await BuildBench.open();
    const benches = await Promise.all([
      BuildBench.open({ mirrorDir }),
      BuildBench.open({ mirrorDir }),
    ]);
    const results = await Promise.allSettled(benches.map((bench) => bench.build()));
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(benches.map((bench) => bench.host.requests.length).sort()).toEqual([0, BUILD_REQUESTS]);
    expect(benches[0]?.control.job('export')).toEqual({ failures: 0, lastSuccessAt: START });
    expect(benches[0]?.files()).toEqual(['current.json', FIRST_FILE]);
  });

  it('publishes nothing once another process has its lease', async () => {
    const bench = await BuildBench.openBuilt({
      intercept: (_request, index) => {
        if (index !== 5) return;
        // The machine slept for two minutes, and the other process woke first.
        bench.now += 2 * MINUTE;
        expect(other.claimLease('export', 'other')).toBe(true);
        return;
      },
    });
    const other = await bench.otherProcess();
    const before = await bench.current();
    bench.publish('"day-2"');
    await expect(bench.build()).rejects.toEqual(failure('lease_lost'));
    expect(bench.host.requests).toHaveLength(BUILD_REQUESTS);
    expect(await bench.current()).toEqual(before);
    expect(bench.files()).toEqual(['current.json', FIRST_FILE]);
    expect(bench.control.job('export')).toEqual({ failures: 0, lastSuccessAt: START });
    expect(bench.control.leaseExpiry('export')).toBe(bench.now + 2 * MINUTE);
  });

  it('records no failure on a job that another process has taken over', async () => {
    const bench = await BuildBench.openBuilt({
      intercept: (_request, index) => {
        if (index !== 5) return;
        bench.now += 2 * MINUTE;
        other.claimLease('export', 'other');
        return new Response(null, { status: 403 });
      },
    });
    const other = await bench.otherProcess();
    bench.publish('"day-2"');
    await expect(bench.build()).rejects.toEqual(failure('source_unreachable'));
    expect(other.job('export')).toEqual({ failures: 0, lastSuccessAt: START });
  });

  it('records no success on a job that another process has taken over', async () => {
    const bench = await BuildBench.openBuilt({
      intercept: () => {
        bench.now += 2 * MINUTE;
        other.claimLease('export', 'other');
        other.recordProgress('export', { phase: 'loading', bytesDone: 5, startedAt: bench.now });
        return;
      },
    });
    const other = await bench.otherProcess();
    expect((await bench.build()).outcome).toBe('unchanged');
    expect(other.job('export')).toEqual({ failures: 0, lastSuccessAt: START });
    expect(other.progress('export')).toMatchObject({ bytesDone: 5 });
    expect(other.leaseExpiry('export')).toBe(bench.now + 2 * MINUTE);
  });

  it('stops where it is when it is told to, which is not a failure', async () => {
    const stop = new AbortController();
    const reason = new Error('SIGTERM');
    const bench = await BuildBench.open({
      intercept: (_request, index) => {
        if (index === 10) stop.abort(reason);
        return;
      },
    });
    await expect(bench.build({ signal: stop.signal })).rejects.toBe(reason);
    expect(bench.host.requests.length).toBeLessThan(13);
    expect(bench.files()).toEqual([]);
    expect(bench.control.job('export')).toEqual({ failures: 0 });
    expect(bench.control.leaseExpiry('export')).toBeUndefined();
    expect(bench.control.progress('export')).toBeUndefined();
    expect((await bench.build()).outcome).toBe('published');
  });

  it('stops after the last byte as well', async () => {
    const stop = new AbortController();
    const bench = await BuildBench.open();
    const record = bench.control.recordProgress.bind(bench.control);
    vi.spyOn(bench.control, 'recordProgress').mockImplementation((job, progress) => {
      record(job, progress);
      if (progress.phase === 'indexing') stop.abort(new Error('SIGTERM'));
    });
    await expect(bench.build({ signal: stop.signal })).rejects.toThrow('SIGTERM');
    expect(bench.host.requests).toHaveLength(BUILD_REQUESTS);
    expect(bench.files()).toEqual([]);
  });

  it('keeps its lease while it waits for the host, and ends at its deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const waiting = signalOnce();
    const bench = await BuildBench.open({
      intercept: (_request, index) => {
        if (index !== 5) return;
        waiting.fire();
        return new Promise<Response>(() => {});
      },
    });
    const other = await bench.otherProcess();
    const outcome = expect(bench.build({ deadlineMs: 20_000 })).rejects.toEqual(
      failure('deadline_exceeded'),
    );
    await waiting.fired;
    bench.now += 15_000;
    vi.advanceTimersByTime(15_000);
    expect(other.leaseExpiry('export')).toBe(START + 15_000 + 2 * MINUTE);
    vi.advanceTimersByTime(5000);
    await outcome;
    expect(bench.files()).toEqual([]);
    expect(bench.control.job('export')).toMatchObject({
      failures: 1,
      nextAttemptAt: bench.now + 15 * MINUTE,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hears within 15 seconds that its lease is gone', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const waiting = signalOnce();
    const bench = await BuildBench.open({
      intercept: (_request, index) => {
        if (index !== 5) return;
        waiting.fire();
        return new Promise<Response>(() => {});
      },
    });
    const other = await bench.otherProcess();
    const outcome = expect(bench.build()).rejects.toEqual(failure('lease_lost'));
    await waiting.fired;
    bench.now += 2 * MINUTE;
    expect(other.claimLease('export', 'other')).toBe(true);
    vi.advanceTimersByTime(15_000);
    await outcome;
    expect(bench.control.job('export')).toEqual({ failures: 0 });
  });

  it('keeps the last directory when the folder can’t be written at the end', async () => {
    const bench = await BuildBench.openBuilt({
      intercept: (_request, index) => {
        // The database is open by the last member, and nothing can be renamed from here on.
        if (index === BUILD_REQUESTS - 1) chmodSync(bench.dir, 0o500);
        return;
      },
    });
    onTestFinished(() => chmodSync(bench.dir, 0o700));
    const before = await bench.current();
    bench.publish('"day-2"');
    await expect(bench.build()).rejects.toMatchObject({ code: 'EACCES' });
    expect(await bench.current()).toEqual(before);
    expect(bench.control.job('export')).toMatchObject({
      failures: 1,
      lastError: expect.stringContaining('EACCES'),
    });
    expect(bench.control.leaseExpiry('export')).toBeUndefined();
  });

  it('keeps the last directory when the pointer can’t be replaced', async () => {
    const bench = await BuildBench.openBuilt({
      intercept: (_request, index) => {
        // Where the pointer's temporary file goes, which is made after the new generation is in place.
        if (index === BUILD_REQUESTS - 1) mkdirSync(temporary);
        return;
      },
    });
    const temporary = `${currentFile(bench.dir)}.${process.pid}.tmp`;
    const before = await bench.current();
    bench.publish('"day-2"');
    await expect(bench.build()).rejects.toThrow();
    expect(await bench.current()).toEqual(before);
    expect(await countFacilities(bench)).toBe(10);
    expect(bench.control.job('export').failures).toBe(1);
    rmdirSync(temporary);
    expect((await bench.build()).outcome).toBe('published');
    expect((await bench.current())?.etag).toBe('"day-2"');
  });
});

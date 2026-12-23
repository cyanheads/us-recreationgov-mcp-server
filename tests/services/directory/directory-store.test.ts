/**
 * @fileoverview Tests for the reading side of the directory: which generation
 * and page lists a request gets, how long it keeps them, what happens when an
 * open file stops answering, and what a caller hears while there is no
 * directory. Generations come from the real builder.
 * @module tests/services/directory/directory-store.test
 */

import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import type { BuildProgress } from '@/services/directory/control-db.js';
import {
  currentFile,
  type ListedPages,
  listedFile,
  versionDir,
  writeListed,
} from '@/services/directory/current-files.js';
import {
  closeStore,
  type Directory,
  findDirectory,
  getDirectory,
  getStatus,
  openStore,
  type StoreOptions,
} from '@/services/directory/directory-store.js';
import { SCHEMA_VERSION } from '@/services/directory/schema.js';
import { BuildBench, HOUR, MINUTE, START } from '../../fixtures/build-bench.js';
import { tempDir } from '../../fixtures/temp-dir.js';

const FIRST_FILE = 'directory-0f1e2d3c.db';
const signal = new AbortController().signal;

const countFacilities = ({ handle }: Directory) =>
  handle.prepare<{ n: number }>('SELECT count(*) AS n FROM facility').get()?.n;

const openOn = (bench: BuildBench, options: Partial<StoreOptions> = {}) =>
  openStore({
    autoBuild: false,
    log: bench.log,
    mirrorDir: bench.mirrorDir,
    now: () => bench.now,
    ...options,
  });

/** A store on the finished small export, which has 10 facilities. */
async function openOnBuilt(options?: Partial<StoreOptions>): Promise<BuildBench> {
  const bench = await BuildBench.openBuilt();
  openOn(bench, options);
  return bench;
}

/** A store on a folder where nothing was built yet, by a server that builds by itself. */
async function openOnNothing(options?: Partial<StoreOptions>): Promise<BuildBench> {
  const bench = await BuildBench.open();
  openOn(bench, { autoBuild: true, ...options });
  return bench;
}

/** Takes away every right to a path until the test ends. */
function lock(path: string, mode: number): void {
  chmodSync(path, mode);
  onTestFinished(() => chmodSync(path, 0o700));
}

afterEach(() => closeStore());

describe('a generation that is replaced', () => {
  it('stays with the requests that hold it, and closes after the last one', async () => {
    const bench = await openOnBuilt();
    const first = await getDirectory(signal);
    const second = await getDirectory(signal);
    bench.publish('"day-2"', { Facilities: 11 });
    await bench.build();

    using next = await getDirectory(signal);
    expect(countFacilities(next)).toBe(11);
    expect(countFacilities(first)).toBe(10);
    first[Symbol.dispose]();
    first[Symbol.dispose](); // letting go twice doesn't count for the other request
    expect(countFacilities(second)).toBe(10);
    second[Symbol.dispose]();
    expect(() => countFacilities(second)).toThrow();
    expect(countFacilities(next)).toBe(11);
  });

  it('keeps answering when the pointer to it is gone', async () => {
    const bench = await openOnBuilt();
    (await getDirectory(signal))[Symbol.dispose]();
    rmSync(currentFile(bench.dir));
    using directory = await getDirectory(signal);
    expect(countFacilities(directory)).toBe(10);
  });

  it('keeps answering while the folder can’t be read', async () => {
    const bench = await openOnBuilt();
    (await getDirectory(signal))[Symbol.dispose]();
    lock(bench.dir, 0o000);
    using directory = await getDirectory(signal);
    expect(countFacilities(directory)).toBe(10);
  });

  it('stays open for a running request when the server stops', async () => {
    await openOnBuilt();
    const directory = await getDirectory(signal);
    closeStore();
    expect(countFacilities(directory)).toBe(10);
    directory[Symbol.dispose]();
    expect(() => countFacilities(directory)).toThrow();
    await expect(getDirectory(signal)).rejects.toThrow('openStore()');
  });
});

describe('the site columns', () => {
  it('are read once per generation, and each request gets those of its own', async () => {
    const bench = await openOnBuilt();
    using first = await getDirectory(signal);
    using second = await getDirectory(signal);
    const columns = first.siteColumns();
    expect(columns.length).toBe(10);
    expect(second.siteColumns()).toBe(columns);

    bench.publish('"day-2"', { Campsites: 12 });
    await bench.build();
    using next = await getDirectory(signal);
    expect(next.siteColumns().length).toBe(12);
    expect(first.siteColumns()).toBe(columns);
  });

  it('can still be read by a request whose generation was replaced meanwhile', async () => {
    const bench = await openOnBuilt();
    using first = await getDirectory(signal);
    bench.publish('"day-2"', { Campsites: 12 });
    await bench.build();
    using next = await getDirectory(signal);
    expect(first.siteColumns().length).toBe(10);
    expect(next.siteColumns().length).toBe(12);
  });
});

describe('the page lists', () => {
  const CAMPGROUNDS = '/campground/sitemap1.xml.gz';
  const TOURS = '/tour/sitemap1.xml.gz';
  const campgrounds = {
    checkedAt: '2026-12-22T06:00:10.000Z',
    readAt: '2026-12-22T06:00:10.000Z',
    paths: ['/camping/campgrounds/f0'],
  };
  const tours = {
    checkedAt: '2026-12-22T06:00:20.000Z',
    readAt: '2026-12-21T06:00:20.000Z', // its last check held a smaller set back
    heldCount: 0,
    paths: ['/ticket/f0/ticket/t0'],
  };
  const partial: ListedPages = {
    schemaVersion: SCHEMA_VERSION,
    expected: [CAMPGROUNDS, TOURS],
    files: { [CAMPGROUNDS]: campgrounds },
  };
  const complete: ListedPages = {
    ...partial,
    files: { [CAMPGROUNDS]: campgrounds, [TOURS]: tours },
  };
  const LISTED = { state: 'listed', path: '/camping/campgrounds/f0' };

  /** What a request says about a record with a page and one without. */
  const describePages = ({
    listed,
    sitemapDate,
    sitemapFilesExpected,
    sitemapFilesRead,
  }: Directory) => ({
    f0: listed('facility', 'f0'),
    f1: listed('facility', 'f1'),
    date: sitemapDate,
    files: [sitemapFilesRead, sitemapFilesExpected],
  });

  it('are picked up as a pass stores them, and stay as they were for a running request', async () => {
    const bench = await openOnBuilt();
    using before = await getDirectory(signal);
    writeListed(bench.dir, partial);
    using during = await getDirectory(signal);
    writeListed(bench.dir, complete);
    using after = await getDirectory(signal);

    const unknown = { state: 'unknown' };
    expect(describePages(before)).toEqual({
      f0: unknown,
      f1: unknown,
      date: undefined,
      files: [0, undefined],
    });
    expect(describePages(during)).toEqual({
      f0: LISTED,
      f1: unknown,
      date: '2026-12-22',
      files: [1, 2],
    });
    expect(describePages(after)).toEqual({
      f0: LISTED,
      f1: { state: 'unlisted' },
      date: '2026-12-21',
      files: [2, 2],
    });
  });

  it('go on with the next generation', async () => {
    const bench = await openOnBuilt();
    writeListed(bench.dir, complete);
    (await getDirectory(signal))[Symbol.dispose]();
    bench.publish('"day-2"', { Facilities: 11 });
    await bench.build();
    using next = await getDirectory(signal);
    expect(countFacilities(next)).toBe(11);
    expect(describePages(next)).toMatchObject({ f0: LISTED, f1: { state: 'unlisted' } });
  });

  it('stay in use when their file is gone', async () => {
    const bench = await openOnBuilt();
    writeListed(bench.dir, complete);
    (await getDirectory(signal))[Symbol.dispose]();
    rmSync(listedFile(bench.dir));
    using directory = await getDirectory(signal);
    expect(describePages(directory)).toMatchObject({ f0: LISTED, files: [2, 2] });
  });

  it('call nothing unlisted when their file is damaged', async () => {
    const bench = await openOnBuilt();
    writeListed(bench.dir, complete);
    writeFileSync(listedFile(bench.dir), `{"schemaVersion":${SCHEMA_VERSION},"expected":[`);
    using directory = await getDirectory(signal);
    expect(directory.listed('facility', 'f1')).toEqual({ state: 'unknown' });
  });
});

describe('a request that is aborted', () => {
  const reason = new Error('The caller left.');

  it('ends with the caller’s reason, whether or not there is a directory', async () => {
    await openOnBuilt();
    await expect(getDirectory(AbortSignal.abort(reason))).rejects.toBe(reason);
    closeStore();
    await openOnNothing();
    await expect(getDirectory(AbortSignal.abort(reason))).rejects.toBe(reason);
  });

  it('while it waits takes nothing with it, and leaves the others alone', async () => {
    const bench = await openOnBuilt();
    const caller = new AbortController();
    const aborted = getDirectory(caller.signal);
    const other = getDirectory(signal);
    caller.abort(reason);
    await expect(aborted).rejects.toBe(reason);
    const directory = await other;
    expect(countFacilities(directory)).toBe(10);

    bench.publish('"day-2"');
    await bench.build();
    using _next = await getDirectory(signal);
    directory[Symbol.dispose]();
    expect(() => countFacilities(directory)).toThrow(); // it was the last one, so the file closed
  });
});

describe('a folder that can only be read', () => {
  /** What a build and a sitemap pass left, on a mount nobody can write. */
  const openReadOnly = async (options: Partial<StoreOptions>) => {
    const bench = await BuildBench.openBuilt();
    writeListed(bench.dir, {
      schemaVersion: SCHEMA_VERSION,
      expected: ['/campground/sitemap1.xml.gz'],
      files: {
        '/campground/sitemap1.xml.gz': {
          checkedAt: '2026-12-22T06:00:10.000Z',
          readAt: '2026-12-22T06:00:10.000Z',
          paths: ['/camping/campgrounds/f0'],
        },
      },
    });
    const mirrorDir = tempDir();
    const dir = versionDir(mirrorDir);
    cpSync(bench.dir, dir, { filter: (path) => !path.includes('control.db'), recursive: true });
    for (const name of readdirSync(dir)) chmodSync(join(dir, name), 0o400);
    lock(dir, 0o500);
    lock(mirrorDir, 0o500);
    openOn(bench, { mirrorDir, ...options });
    return { bench, dir };
  };

  it('serves everything, and is left as it was', async () => {
    const { bench, dir } = await openReadOnly({ autoBuild: false });
    using directory = await getDirectory(signal);
    expect(directory.dataAsOf).toBe('2026-12-21');
    expect(countFacilities(directory)).toBe(10);
    expect(directory.siteColumns().length).toBe(10);
    expect(directory.listed('facility', 'f0').state).toBe('listed');
    expect(directory.listed('facility', 'f1').state).toBe('unlisted');
    const status = await getStatus();
    expect(status.state).toBe('ready');
    expect(status).not.toHaveProperty('lastError'); // nothing here is meant to write
    expect(readdirSync(dir).sort()).toEqual(['current.json', FIRST_FILE, 'listed.json']);
    expect(bench.logged).toEqual([]);
  });

  it('serves too when it was meant to be refreshed, and the status says that it isn’t', async () => {
    await openReadOnly({ autoBuild: true });
    using directory = await getDirectory(signal);
    expect(countFacilities(directory)).toBe(10);
    expect(await getStatus()).toMatchObject({
      state: 'ready',
      lastError: expect.stringMatching(/^The directory folder can't be written: ./),
    });
  });
});

describe('an open file that stops answering', () => {
  /** Damages the open file. With a sound copy in its place, the pointer still names it. */
  const damage = (bench: BuildBench, isRestored: boolean) => {
    const file = join(bench.dir, FIRST_FILE);
    const copy = `${file}.copy`;
    copyFileSync(file, copy);
    truncateSync(file, 0);
    if (isRestored) renameSync(copy, file);
  };

  it('is replaced by what the pointer names', async () => {
    const bench = await openOnBuilt();
    (await getDirectory(signal))[Symbol.dispose]();
    damage(bench, true);
    using directory = await getDirectory(signal);
    expect(countFacilities(directory)).toBe(10);
  });

  it('leaves the usual error when nothing else opens, after one more look', async () => {
    const bench = await openOnBuilt();
    (await getDirectory(signal))[Symbol.dispose]();
    damage(bench, false);
    await expect(getDirectory(signal)).rejects.toMatchObject({
      data: { reason: 'directory_not_built' },
    });
    expect(bench.logged).toEqual([
      {
        level: 'warning',
        message: 'The current directory file is missing or damaged.',
        details: undefined,
      },
    ]);
  });

  it('is replaced for every request that is waiting', async () => {
    const bench = await openOnBuilt();
    (await getDirectory(signal))[Symbol.dispose]();
    damage(bench, true);
    const waiting = await Promise.allSettled([1, 2, 3].map(() => getDirectory(signal)));
    expect(waiting.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
  });

  it('gives every request that is waiting the same error when nothing else opens', async () => {
    const bench = await openOnBuilt();
    (await getDirectory(signal))[Symbol.dispose]();
    damage(bench, false);
    const waiting = await Promise.allSettled([1, 2, 3].map(() => getDirectory(signal)));
    const refused = expect.objectContaining({
      status: 'rejected',
      reason: expect.objectContaining({ data: { reason: 'directory_not_built' } }),
    });
    expect(waiting).toEqual([refused, refused, refused]);
    expect(bench.logged).toHaveLength(1); // they shared one look
  });
});

describe('a published file that can’t be opened yet', () => {
  /** Publishes 11 facilities, with the new file out of reach until the returned function runs. */
  const publishUnreachable = async (bench: BuildBench) => {
    bench.publish('"day-2"', { Facilities: 11 });
    const file = join(bench.dir, (await bench.build()).generation.file);
    renameSync(file, `${file}.away`);
    return () => renameSync(`${file}.away`, file);
  };
  const countNow = async () => {
    using directory = await getDirectory(signal);
    return countFacilities(directory);
  };

  it('is tried again a minute later, and the last one answers until then', async () => {
    const bench = await openOnBuilt();
    expect(await countNow()).toBe(10);
    const restore = await publishUnreachable(bench);
    expect(await countNow()).toBe(10);
    bench.now += 60_000;
    expect(await countNow()).toBe(10);
    restore();
    // The second try was just now, so requests don't each open a file.
    bench.now += 59_999;
    expect(await countNow()).toBe(10);
    bench.now += 1;
    expect(await countNow()).toBe(11);
    // One that lasts is reported once.
    expect(bench.logged.filter(({ level }) => level === 'warning')).toHaveLength(1);
  });

  it('is tried again at once when the clock was set back since', async () => {
    const bench = await openOnBuilt();
    expect(await countNow()).toBe(10);
    const restore = await publishUnreachable(bench);
    expect(await countNow()).toBe(10);
    restore();
    bench.now -= 86_400_000;
    expect(await countNow()).toBe(11);
  });

  it('is tried again at once when the last one stops answering', async () => {
    const bench = await openOnBuilt();
    expect(await countNow()).toBe(10);
    const restore = await publishUnreachable(bench);
    expect(await countNow()).toBe(10);
    restore();
    truncateSync(join(bench.dir, FIRST_FILE), 0);
    expect(await countNow()).toBe(11);
  });

  it('is tried at every request while there is no earlier one', async () => {
    const bench = await openOnNothing();
    await bench.build();
    const file = join(bench.dir, FIRST_FILE);
    renameSync(file, `${file}.away`);
    await expect(getDirectory(signal)).rejects.toThrow();
    renameSync(`${file}.away`, file);
    expect(await countNow()).toBe(10);
  });
});

/** What a request gets instead of a directory. */
const refusal = () =>
  getDirectory(signal).then(
    () => {
      throw new Error('There is a directory.');
    },
    (error: unknown) => error as { code: number; data: Record<string, unknown>; message: string },
  );

/** Shows `control.db` a build at work since {@link START}, as its process does. */
const showProgress = (bench: BuildBench, progress: Partial<BuildProgress> = {}) => {
  bench.control.claimLease('export', 'builder');
  bench.control.recordProgress('export', {
    phase: 'downloading',
    bytesDone: 0,
    bytesTotal: 171_000_000,
    startedAt: START,
    ...progress,
  });
};

describe('while the first build is on its way, a request', () => {
  it('hears how much is downloaded and when to come back', async () => {
    const bench = await openOnNothing();
    bench.now += 31_000;
    showProgress(bench, { bytesDone: 62_000_000 });
    const { code, data, message } = await refusal();
    expect(code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(message).toBe(
      'First start: downloading the Recreation.gov directory (62 of 171 MB). This happens once; later starts reuse it.',
    );
    // 109 MB are left at 2 MB a second, and loading takes 15 more.
    expect(data).toEqual({
      reason: 'directory_not_ready',
      phase: 'downloading',
      bytes_done: 62_000_000,
      bytes_total: 171_000_000,
      retryAfter: 70,
    });
  });

  it('hears less as the end comes near, but never to come back at once', async () => {
    const bench = await openOnNothing();
    bench.now += 85_000;
    showProgress(bench, { bytesDone: 170_000_000 }); // half a second is left
    expect((await refusal()).data.retryAfter).toBe(16);
    showProgress(bench, { phase: 'loading', bytesDone: 171_000_000 });
    expect((await refusal()).data).toMatchObject({ phase: 'loading', retryAfter: 15 });
    showProgress(bench, { phase: 'indexing', bytesDone: 171_000_000 });
    const { data, message } = await refusal();
    expect(data.phase).toBe('indexing');
    expect(data.retryAfter).toBeGreaterThanOrEqual(5);
    expect(data.retryAfter).toBeLessThanOrEqual(15);
    expect(message).toMatch(
      /^First start: .*downloaded.* This happens once; later starts reuse it\.$/,
    );
  });

  it.each([
    ['before the build has started', () => {}, {}],
    [
      'before the first byte',
      (bench: BuildBench) => showProgress(bench),
      { bytes_total: 171_000_000 },
    ],
    [
      'when the first bytes came within a millisecond',
      (bench: BuildBench) => showProgress(bench, { bytesDone: 1_000 }),
      { bytes_done: 1_000, bytes_total: 171_000_000 },
    ],
  ])('gets a wait it can use %s', async (_when, prepare, amounts) => {
    const bench = await openOnNothing();
    prepare(bench);
    const { data, message } = await refusal();
    expect(data).toEqual({
      reason: 'directory_not_ready',
      phase: 'downloading',
      bytes_done: 0,
      ...amounts,
      retryAfter: expect.any(Number),
    });
    expect(data.retryAfter).toBeGreaterThanOrEqual(15);
    expect(data.retryAfter).toBeLessThan(HOUR / 1000);
    expect(message).toMatch(/^First start: /);
  });

  it('gets the directory as soon as it is published', async () => {
    const bench = await openOnNothing();
    expect((await refusal()).data.reason).toBe('directory_not_ready');
    await bench.build();
    using directory = await getDirectory(signal);
    expect(countFacilities(directory)).toBe(10);
  });
});

describe('after a first build that failed, a request', () => {
  it.each([
    ['at once', 0, 900],
    ['ten minutes later', 10 * MINUTE, 300],
    ['a moment before the next attempt', 15 * MINUTE - 1, 5],
    ['when the next attempt is late', HOUR, 5],
  ])('%s hears why, and when the next attempt starts', async (_when, laterMs, retryAfter) => {
    const bench = await openOnNothing();
    bench.control.recordFailure('export', 'ridb.recreation.gov answered 403.');
    bench.now += laterMs;
    const { code, data, message } = await refusal();
    expect(code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(data).toEqual({
      reason: 'directory_build_failed',
      next_attempt_at: '2026-12-22T06:15:00.000Z',
      retryAfter,
    });
    expect(message).toContain('ridb.recreation.gov answered 403.');
    expect(message).toContain('2026-12-22T06:15:00.000Z');
  });

  it('is told to come back right away when the clock was set back since', async () => {
    const bench = await openOnNothing();
    bench.control.recordFailure('export', 'The host is down.');
    bench.now -= HOUR; // so nobody knows when that was, and the job is due
    expect((await refusal()).data).toEqual({
      reason: 'directory_build_failed',
      next_attempt_at: '2026-12-22T05:00:00.000Z',
      retryAfter: 5,
    });
  });

  it('hears of progress again once the next attempt runs', async () => {
    const bench = await openOnNothing();
    bench.control.recordFailure('export', 'The host is down.');
    bench.now += 15 * MINUTE;
    showProgress(bench, { startedAt: bench.now });
    expect((await refusal()).data.reason).toBe('directory_not_ready');
  });
});

describe('with automatic building off, a request', () => {
  it('hears that nothing was built, even after an operator’s build failed', async () => {
    const bench = await openOnNothing({ autoBuild: false });
    const { code, data } = await refusal();
    expect(code).toBe(JsonRpcErrorCode.ConfigurationError);
    expect(data).toEqual({ reason: 'directory_not_built' });
    bench.control.recordFailure('export', 'The host is down.');
    expect((await refusal()).data).toEqual({ reason: 'directory_not_built' });
  });

  it('hears of an operator’s build that is running', async () => {
    const bench = await openOnNothing({ autoBuild: false });
    showProgress(bench);
    expect((await refusal()).data).toMatchObject({
      reason: 'directory_not_ready',
      bytes_total: 171_000_000,
    });
  });
});

describe('a request that can do without a directory', () => {
  const reason = new Error('The caller left.');

  it('gets the current one, and closes it like any other once it is replaced', async () => {
    const bench = await openOnBuilt();
    const first = (await findDirectory(signal)) as Directory;
    expect(countFacilities(first)).toBe(10);
    bench.publish('"day-2"', { Facilities: 11 });
    await bench.build();
    using next = (await findDirectory(signal)) as Directory;
    expect(countFacilities(next)).toBe(11);
    expect(countFacilities(first)).toBe(10);
    first[Symbol.dispose]();
    expect(() => countFacilities(first)).toThrow();
  });

  it.each<[when: string, autoBuild: boolean, prepare: (bench: BuildBench) => void]>([
    ['while nobody builds one', false, () => {}],
    ['before the first build has started', true, () => {}],
    ['while the first build runs', true, (bench) => showProgress(bench, { bytesDone: 62_000_000 })],
    [
      'after the first build failed',
      true,
      (bench) => bench.control.recordFailure('export', 'The host is down.'),
    ],
  ])('gets none %s, and gets one as soon as it is published', async (_when, autoBuild, prepare) => {
    const bench = await openOnNothing({ autoBuild });
    prepare(bench);
    expect(await findDirectory(signal)).toBeUndefined();
    bench.control.releaseLease('export', 'builder');
    await bench.build();
    using directory = (await findDirectory(signal)) as Directory;
    expect(countFacilities(directory)).toBe(10);
  });

  it('gets none from a folder that can’t be made', async () => {
    const file = join(tempDir(), 'mirror');
    writeFileSync(file, '');
    openStore({ autoBuild: true, log: () => {}, mirrorDir: file, now: () => START });
    expect(await findDirectory(signal)).toBeUndefined();
  });

  it('ends with the caller’s reason when it is aborted, before and while it looks', async () => {
    const bench = await openOnBuilt();
    await expect(findDirectory(AbortSignal.abort(reason))).rejects.toBe(reason);
    const caller = new AbortController();
    const aborted = findDirectory(caller.signal);
    const other = findDirectory(signal);
    caller.abort(reason);
    await expect(aborted).rejects.toBe(reason);
    const directory = (await other) as Directory;

    bench.publish('"day-2"');
    await bench.build();
    using _next = await findDirectory(signal);
    directory[Symbol.dispose]();
    expect(() => countFacilities(directory)).toThrow(); // the aborted one held nothing open
  });
});

describe('a folder that can’t be written and holds no directory', () => {
  const openUnwritable = (mirrorDir: string) =>
    openStore({ autoBuild: true, log: () => {}, mirrorDir, now: () => START });

  it.each([
    [
      'can’t be created',
      () => {
        const parent = tempDir();
        lock(parent, 0o500);
        return join(parent, 'mirror');
      },
    ],
    [
      'is a file',
      () => {
        const file = join(tempDir(), 'mirror');
        writeFileSync(file, '');
        return file;
      },
    ],
    [
      'takes no new files',
      () => {
        const mirrorDir = tempDir();
        mkdirSync(versionDir(mirrorDir));
        lock(versionDir(mirrorDir), 0o500);
        return mirrorDir;
      },
    ],
    [
      'holds a control file that isn’t one',
      () => {
        const mirrorDir = tempDir();
        mkdirSync(versionDir(mirrorDir));
        writeFileSync(join(versionDir(mirrorDir), 'control.db'), 'not a database, '.repeat(100));
        return mirrorDir;
      },
    ],
  ])('because it %s is reported as the operator’s to fix', async (_why, prepare) => {
    const mirrorDir = prepare();
    openUnwritable(mirrorDir);
    const { code, data, message } = await refusal();
    expect(code).toBe(JsonRpcErrorCode.ConfigurationError);
    expect(data).toEqual({ reason: 'directory_unwritable' });
    expect(message).not.toContain(dirname(mirrorDir)); // callers don't learn the server's paths
    expect(await getStatus()).toEqual({
      state: 'failed',
      lastError: expect.stringMatching(/^The directory folder can't be written: ./),
    });
  });

  // SQLite opens a read-only file without an error, and `BEGIN IMMEDIATE` then takes no write lock.
  it('because its control file is read-only is reported as the operator’s to fix', async () => {
    const bench = await openOnNothing();
    lock(join(bench.dir, 'control.db'), 0o400);
    expect((await refusal()).data).toEqual({ reason: 'directory_unwritable' });
  });
});

describe('the status', () => {
  /** What the small export holds: every site in the first of ten campgrounds. */
  const directory = {
    exportDate: '2026-12-21',
    counts: {
      areas: 10,
      campgrounds: 10,
      campgroundsWithoutCoordinates: 0,
      campgroundsWithoutSites: 9,
      campsites: 10,
      entriesWithoutFacility: 0,
      facilities: 10,
      facilitiesWithoutAgency: 0,
      facilitiesWithoutState: 0,
      managementSites: 0,
      permitEntries: 10,
      tours: 10,
    },
    sitemapFilesRead: 0,
  };

  it('is building from the start on, first without numbers', async () => {
    const bench = await openOnNothing();
    expect(await getStatus()).toEqual({ state: 'building' });
    showProgress(bench, { bytesDone: 62_000_000 });
    expect(await getStatus()).toEqual({
      state: 'building',
      phase: 'downloading',
      bytesDone: 62_000_000,
      bytesTotal: 171_000_000,
    });
  });

  it('is failed with the reason and the next attempt', async () => {
    const bench = await openOnNothing();
    bench.control.recordFailure('export', 'The host is down.');
    expect(await getStatus()).toEqual({
      state: 'failed',
      lastError: 'The host is down.',
      nextAttemptAt: '2026-12-22T06:15:00.000Z',
    });
  });

  it('is off when nobody builds, and names no attempt that won’t come', async () => {
    const bench = await openOnNothing({ autoBuild: false });
    expect(await getStatus()).toEqual({ state: 'off' });
    bench.control.recordFailure('export', 'The host is down.');
    expect(await getStatus()).toEqual({ state: 'off', lastError: 'The host is down.' });
    showProgress(bench);
    expect(await getStatus()).toMatchObject({ state: 'building', phase: 'downloading' });
  });

  it('is ready with what the directory holds and how far its page lists are', async () => {
    const bench = await openOnBuilt({ autoBuild: true });
    expect(await getStatus()).toEqual({ state: 'ready', directory });
    writeListed(bench.dir, {
      schemaVersion: SCHEMA_VERSION,
      expected: ['/permit/sitemap1.xml.gz', '/tour/sitemap1.xml.gz'],
      files: {
        '/permit/sitemap1.xml.gz': {
          checkedAt: '2026-12-22T06:00:10.000Z',
          readAt: '2026-12-22T06:00:10.000Z',
          paths: [],
        },
      },
    });
    expect(await getStatus()).toEqual({
      state: 'ready',
      directory: {
        ...directory,
        sitemapDate: '2026-12-22',
        sitemapFilesExpected: 2,
        sitemapFilesRead: 1,
      },
    });
  });

  it('is refreshing while the next one is built, then ready again, with the last failure', async () => {
    const bench = await openOnBuilt({ autoBuild: true });
    showProgress(bench, { phase: 'loading', bytesDone: 171_000_000 });
    expect(await getStatus()).toEqual({
      state: 'refreshing',
      directory,
      phase: 'loading',
      bytesDone: 171_000_000,
      bytesTotal: 171_000_000,
    });
    bench.control.releaseLease('export', 'builder', () =>
      bench.control.recordFailure('export', 'The host is down.'),
    );
    expect(await getStatus()).toEqual({
      state: 'ready',
      directory,
      lastError: 'The host is down.',
      nextAttemptAt: '2026-12-22T06:15:00.000Z',
    });
    bench.control.claimLease('export', 'retry');
    expect(await getStatus()).toEqual({
      state: 'refreshing',
      directory,
      lastError: 'The host is down.',
    });
  });
});

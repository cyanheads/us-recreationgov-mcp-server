/**
 * @fileoverview Tests for reading the site's page lists: what a pass asks for
 * and how fast, what it keeps when the index or a file changes, shrinks, or
 * can't be read, and how it ends when it is stopped or loses its lease, clock,
 * or folder. Only the site and the clock are fake; the lease, `listed.json`, and
 * the parsing are real.
 * @module tests/services/directory/sitemap-sync.test
 */

import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, onTestFinished } from 'vitest';
import { ControlDb } from '@/services/directory/control-db.js';
import {
  type ListedFile,
  type ListedPages,
  readListed,
  versionDir,
  writeListed,
} from '@/services/directory/current-files.js';
import type { HttpDeps } from '@/services/directory/http-client.js';
import type { DirectoryLog } from '@/services/directory/log.js';
import { SCHEMA_VERSION } from '@/services/directory/schema.js';
import {
  CRAWL_DELAY_MS,
  type SitemapResult,
  syncSitemaps,
} from '@/services/directory/sitemap-sync.js';
import { SITE_URL } from '@/services/directory/types.js';
import { tempDir } from '../../fixtures/temp-dir.js';
import { growthOf } from './regex-steps.js';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
const START = Date.UTC(2026, 11, 22, 6);

const INDEX = '/sitemap.xml.gz';
const PERMITS = '/permit/sitemap1.xml.gz';
const AREAS = '/recarea/sitemap1.xml.gz';
const TICKETS = '/ticket/sitemap1.xml.gz';

const locations = (paths: string[]) =>
  paths.map((path) => `<loc>${SITE_URL}${path}</loc>`).join('');
/** The index and the files come packed, without a `content-encoding`. */
const packed = (xml: string) => new Response(gzipSync(xml));
const indexOf = (files: string[]) => packed(`<sitemapindex>${locations(files)}</sitemapindex>`);

/** That many sitemap paths, of made-up types. */
const manyFiles = (count: number) =>
  Array.from({ length: count }, (_, n) => `/type${n}/sitemap1.xml.gz`);

interface SiteBench {
  /** Answers by path that replace the regular ones. */
  answers: Map<string, () => Response>;
  control: ControlDb;
  dir: string;
  /** Page paths by sitemap file, for the index and the files alike. */
  files: Record<string, string[]>;
  logged: Parameters<DirectoryLog>[];
  now: number;
  /** A second connection to `control.db`, as another process has. */
  other: ControlDb;
  /** Paths asked for, in order. */
  requests: string[];
  /** Waits between two requests. Returns at once unless a test replaces it. */
  sleep: HttpDeps['sleep'];
  /** Stops the pass, as the end of the server does. */
  stop: AbortController;
  sync: () => Promise<SitemapResult>;
}

/** @param intercept Called before each answer; a response it returns replaces the regular one. */
async function openSite(intercept: (path: string) => Response | undefined = () => undefined) {
  const mirrorDir = tempDir();
  const dir = versionDir(mirrorDir);
  mkdirSync(dir);
  const [control, other] = await Promise.all([
    ControlDb.open(dir, () => bench.now),
    ControlDb.open(dir, () => bench.now),
  ]);
  onTestFinished(() => {
    control.close();
    other.close();
  });
  const answer = (path: string): Response => {
    if (path === INDEX) return indexOf(Object.keys(bench.files));
    const pages = bench.files[path];
    if (!pages) throw new Error(`Unexpected request: ${path}`);
    return packed(`<urlset>${locations(pages)}</urlset>`);
  };
  const fetchPage: HttpDeps['fetch'] = async (address, init) => {
    const { origin, pathname } = new URL(address);
    bench.requests.push(pathname);
    if (origin !== SITE_URL) throw new Error(`Unexpected request: ${address}`);
    const response = intercept(pathname) ?? bench.answers.get(pathname)?.() ?? answer(pathname);
    init?.signal?.throwIfAborted();
    return response;
  };
  const bench: SiteBench = {
    answers: new Map(),
    control,
    dir,
    files: {
      [PERMITS]: ['/permits/233273'],
      [AREAS]: ['/gateways/1092'],
      [TICKETS]: ['/ticket/234640/ticket/1'],
    },
    logged: [],
    now: START,
    other,
    requests: [],
    sleep: () => Promise.resolve(),
    stop: new AbortController(),
    sync: () =>
      syncSitemaps(
        {
          fetch: fetchPage,
          log: (...line) => bench.logged.push(line),
          now: () => bench.now,
          sleep: (ms, signal) => bench.sleep(ms, signal),
        },
        {
          control,
          crawlDelayMs: CRAWL_DELAY_MS,
          deadlineMs: 20 * MINUTE,
          mirrorDir,
          signal: bench.stop.signal,
          siteUrl: SITE_URL,
        },
      ),
  };
  return bench;
}

/** A site whose three files were read at {@link START}, a day ago, with the requests forgotten. */
async function openReadSite(): Promise<{ before: ListedPages; bench: SiteBench }> {
  const bench = await openSite();
  await bench.sync();
  bench.requests.length = 0;
  bench.now += DAY;
  return { bench, before: await storedPages(bench) };
}

async function storedPages({ dir }: SiteBench): Promise<ListedPages> {
  const pages = await readListed(dir);
  if (!pages) throw new Error('No page lists are stored.');
  return pages;
}

/** A set as a check at `now` stores it. */
const readAt = (now: number, paths: string[]): ListedFile => {
  const date = new Date(now).toISOString();
  return { checkedAt: date, readAt: date, paths };
};

const failure = (reason: string) =>
  expect.objectContaining({ data: expect.objectContaining({ reason }) });

describe('a complete pass', () => {
  it('reads the 21 files the real index names for records, once each', async () => {
    const bench = await openSite();
    // As published on 2026-12-22.
    const index = readFileSync(new URL('./sitemap-index.xml', import.meta.url), 'utf8');
    bench.answers.set(INDEX, () => packed(index));
    // Its 26 entries without `navigation`, `search`, and the three files of `campsites`.
    const files = [
      'timedentry',
      'venuereservations',
      'museum',
      'kiosk',
      'ticketfacility',
      'activitypass',
      'treepermit',
      'visitorcenter',
      'federal',
      'nationalfishhatchery',
      'tour',
      'timedentry_tour',
      'vehiclepermit',
      'recarea',
      'campground',
      'permit',
      'facility',
      'cemeteryandmemorial',
      'constructioncampsite',
      'library',
      'archives',
    ].map((type) => `/${type}/sitemap1.xml.gz`);
    bench.files = Object.fromEntries(files.map((file, n) => [file, [`/camping/poi/${n}`]]));

    expect(await bench.sync()).toEqual({ expected: 21, held: [], read: 21 });
    expect(bench.requests).toEqual([INDEX, ...files]);
    expect(await storedPages(bench)).toEqual({
      schemaVersion: SCHEMA_VERSION,
      expected: files,
      files: Object.fromEntries(
        files.map((file, n) => [file, readAt(START, [`/camping/poi/${n}`])]),
      ),
    });
    expect(bench.control.job('sitemaps')).toEqual({ failures: 0, lastSuccessAt: START });
    expect(bench.control.leaseExpiry('sitemaps')).toBeUndefined();
    expect(bench.logged).toEqual([]);
  });

  it('leaves 10 seconds between two requests, after a failed one too', async () => {
    const askedAt: number[] = [];
    const bench: SiteBench = await openSite(() => {
      askedAt.push(bench.now - START);
      return;
    });
    bench.sleep = async (ms) => {
      bench.now += ms;
    };
    bench.answers.set(PERMITS, () => new Response(null, { status: 503 }));
    await expect(bench.sync()).rejects.toEqual(failure('sitemap_incomplete'));
    expect(askedAt).toEqual([0, 10 * SECOND, 20 * SECOND, 30 * SECOND]);

    // The two files it has are neither asked for nor waited for.
    askedAt.length = 0;
    bench.answers.clear();
    await bench.sync();
    expect(askedAt).toEqual([30 * SECOND, 40 * SECOND]);
  });

  it('takes each page once from the text of the file, and no picture', async () => {
    const bench = await openSite();
    bench.answers.set(
      PERMITS,
      // Some caches unpack the file on the way.
      () =>
        new Response(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
  <url>
    <loc>/permits/233273</loc>
    <lastmod>2026-12-22T07:00:06Z</lastmod>
    <image:image><image:loc>https://cdn.recreation.gov/public/233273.webp</image:loc></image:image>
  </url>
  <url><loc>
    ${SITE_URL}/permits/445863
  </loc></url>
  <url><loc>/permits/233273</loc></url>
  <url><loc>/activitypass/AP1&amp;2</loc></url>
  <url><loc>${SITE_URL}/</loc></url>
  <url><loc></loc></url>
</urlset>`),
    );
    await bench.sync();
    expect((await storedPages(bench)).files[PERMITS]?.paths).toEqual([
      '/permits/233273',
      '/permits/445863',
      '/activitypass/AP1&2',
    ]);
  });

  it('takes about twice as much work for a file twice as long, however broken', async () => {
    const readBroken = async (length: number) => {
      const bench = await openSite();
      bench.files = { [PERMITS]: [] };
      const broken = `<urlset><loc>${' '.repeat(length)}<loc>/permits/1</loc></urlset>`;
      bench.answers.set(PERMITS, () => packed(broken));
      await bench.sync();
      expect((await storedPages(bench)).files[PERMITS]?.paths).toEqual(['/permits/1']);
    };
    expect(await growthOf(readBroken, 200)).toBeLessThan(2.5);
  });

  it('asks this site alone, once per file, whatever the index says', async () => {
    const bench = await openSite();
    bench.answers.set(INDEX, () =>
      packed(`<sitemapindex>
        <loc>https://elsewhere.example${PERMITS}</loc>
        <loc>${PERMITS}</loc>
        <loc>${SITE_URL}${PERMITS}</loc>
        <loc>${SITE_URL}/api/sitemap1.xml.gz</loc>
        <loc>${SITE_URL}/campsites_ada/sitemap1.xml.gz</loc>
        <loc>${SITE_URL}/account/profile</loc>
      </sitemapindex>`),
    );
    expect(await bench.sync()).toEqual({ expected: 1, held: [], read: 1 });
    expect(bench.requests).toEqual([INDEX, PERMITS]);
  });
});

describe('an index that names other files than the last time', () => {
  const VENUES = '/venuereservations/sitemap1.xml.gz';
  const MORE_PERMITS = '/permit/sitemap2.xml.gz';

  it('has the new ones read at once, a type nobody knows and a second page alike', async () => {
    const bench = await openSite();
    await bench.sync();
    bench.requests.length = 0;
    bench.now += MINUTE;
    bench.files['/moonbase/sitemap1.xml.gz'] = ['/moonbases/7'];
    bench.files[MORE_PERMITS] = ['/permits/445863'];

    expect(await bench.sync()).toEqual({ expected: 5, held: [], read: 2 });
    expect(bench.requests).toEqual([INDEX, '/moonbase/sitemap1.xml.gz', MORE_PERMITS]);
    expect((await storedPages(bench)).files).toEqual({
      [PERMITS]: readAt(START, ['/permits/233273']),
      [AREAS]: readAt(START, ['/gateways/1092']),
      [TICKETS]: readAt(START, ['/ticket/234640/ticket/1']),
      '/moonbase/sitemap1.xml.gz': readAt(START + MINUTE, ['/moonbases/7']),
      [MORE_PERMITS]: readAt(START + MINUTE, ['/permits/445863']),
    });
  });

  it('drops the set of a type that is gone', async () => {
    const bench = await openSite();
    await bench.sync();
    delete bench.files[TICKETS];
    expect(await bench.sync()).toEqual({ expected: 2, held: [], read: 0 });
    const { expected, files } = await storedPages(bench);
    expect(expected).toEqual([PERMITS, AREAS]);
    expect(Object.keys(files)).toEqual([PERMITS, AREAS]);
  });

  it('leaves the set of a renamed type open until its new file was read', async () => {
    const bench = await openSite();
    await bench.sync();
    delete bench.files[TICKETS];
    bench.files[VENUES] = ['/venues/VR2299'];
    bench.answers.set(VENUES, () => new Response(null, { status: 404 }));
    await expect(bench.sync()).rejects.toEqual(failure('sitemap_incomplete'));
    const { expected, files } = await storedPages(bench);
    expect(expected).toEqual([PERMITS, AREAS, VENUES]);
    expect(Object.keys(files)).toEqual([PERMITS, AREAS]);

    bench.answers.clear();
    expect(await bench.sync()).toEqual({ expected: 3, held: [], read: 1 });
    expect((await storedPages(bench)).files[VENUES]?.paths).toEqual(['/venues/VR2299']);
  });
});

/** The largest file the sitemap protocol allows. */
const FILE_LIMIT = 50 * 1024 * 1024;
/** One byte more than that, in about 50 KB. */
const oversized = gzipSync(`<urlset>${' '.repeat(FILE_LIMIT - 7)}`);

/** What a request can get instead of a file. */
const UNUSABLE: [name: string, answer: () => Response][] = [
  ['is missing', () => new Response('<Error/>', { status: 404 })],
  ['gets an error from the server', () => new Response(null, { status: 500 })],
  // Nothing conditional was asked, so there is no copy this could refer to.
  ['is said not to have changed', () => new Response(null, { status: 304 })],
  ['is a web page', () => new Response('<!doctype html><title>Recreation.gov</title>')],
  ['is empty', () => new Response('')],
  [
    'is cut short',
    () => new Response(gzipSync(`<urlset>${locations(['/permits/1'])}`).subarray(0, 40)),
  ],
  [
    'breaks off on the way',
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(gzipSync('<urlset>').subarray(0, 8)));
          },
          pull(controller) {
            controller.error(new TypeError('terminated'));
          },
        }),
      ),
  ],
  [
    'gets no answer',
    () => {
      throw new TypeError('fetch failed');
    },
  ],
  ['unpacks to over 50 MB', () => new Response(oversized)],
  ['lists over 50,000 pages', () => packed(`<urlset>${'<loc>/a/1</loc>'.repeat(50_001)}</urlset>`)],
];

describe('an index that can’t be used', () => {
  it.each([
    ...UNUSABLE,
    ['names no files', () => packed('<sitemapindex></sitemapindex>')],
    ['is a page list', () => packed(`<urlset>${locations([PERMITS])}</urlset>`)],
    ['names 101 files', () => indexOf(manyFiles(101))],
  ] as typeof UNUSABLE)(
    'because it %s ends the pass and keeps every set',
    async (_name, answer) => {
      const { bench, before } = await openReadSite();
      bench.answers.set(INDEX, answer);
      await expect(bench.sync()).rejects.toEqual(failure('source_unreachable'));
      expect(bench.requests).toEqual([INDEX]);
      expect(await storedPages(bench)).toEqual(before);
      expect(bench.control.job('sitemaps')).toMatchObject({
        failures: 1,
        nextAttemptAt: bench.now + 15 * MINUTE,
      });
    },
  );
});

describe('a pass whose lease another process took', () => {
  /** The machine slept for two minutes during one request, and the other process woke first. */
  const loseLeaseAt = async (path: string, response?: Response) => {
    const bench: SiteBench = await openSite((asked) => {
      if (asked !== path) return;
      bench.now += 2 * MINUTE;
      expect(bench.other.claimLease('sitemaps', 'other')).toBe(true);
      return response;
    });
    return bench;
  };

  it('ends there as a lost lease, not as one with an unreadable file', async () => {
    const bench = await loseLeaseAt(AREAS);
    await expect(bench.sync()).rejects.toEqual(failure('lease_lost'));
    expect(bench.requests).toEqual(['/sitemap.xml.gz', PERMITS, AREAS]);
    expect(Object.keys((await readListed(bench.dir))?.files ?? {})).toEqual([PERMITS]);
    expect(bench.other.job('sitemaps')).toEqual({ failures: 0 });
    expect(bench.other.leaseExpiry('sitemaps')).toBe(bench.now + 2 * MINUTE);
  });

  it('records no failure either when the last file can’t be read', async () => {
    const bench = await loseLeaseAt(TICKETS, new Response(null, { status: 403 }));
    await expect(bench.sync()).rejects.toThrow();
    expect(bench.other.job('sitemaps')).toEqual({ failures: 0 });
  });
});

describe('the largest a site may be', () => {
  it('is 100 files', async () => {
    const bench = await openSite();
    bench.files = Object.fromEntries(manyFiles(100).map((file, n) => [file, [`/permits/${n}`]]));
    expect(await bench.sync()).toEqual({ expected: 100, held: [], read: 100 });
  });

  it('is 50 MB and 50,000 pages in one of them', async () => {
    const bench = await openSite();
    const pages = '<loc>/permits/1</loc>'.repeat(50_000);
    const padding = ' '.repeat(FILE_LIMIT - pages.length - '<urlset></urlset>'.length);
    bench.answers.set(PERMITS, () => packed(`<urlset>${pages}${padding}</urlset>`));
    expect(await bench.sync()).toEqual({ expected: 3, held: [], read: 3 });
    expect((await storedPages(bench)).files[PERMITS]?.paths).toEqual(['/permits/1']);
  });

  it('is told while a file still arrives, which ends there', async () => {
    const bench = await openSite();
    const megabyte = new Uint8Array(1024 * 1024).fill(32);
    let served = 0;
    bench.answers.set(
      AREAS,
      () =>
        new Response(
          new ReadableStream(
            {
              pull(controller) {
                served++;
                controller.enqueue(megabyte);
              },
            },
            { highWaterMark: 0 },
          ),
        ),
    );
    await expect(bench.sync()).rejects.toEqual(failure('sitemap_incomplete'));
    expect(served).toBe(51);
    expect(bench.control.job('sitemaps').lastError).toContain(`${AREAS} is over 50 MB`);
    expect(Object.keys((await storedPages(bench)).files)).toEqual([PERMITS, TICKETS]);
  });
});

describe('a file that can’t be read', () => {
  it('leaves the others to be stored, and is the only one asked for next time', async () => {
    let isDown = true;
    const bench = await openSite((path) =>
      isDown && path === AREAS ? new Response(null, { status: 403 }) : undefined,
    );
    await expect(bench.sync()).rejects.toEqual(failure('sitemap_incomplete'));
    expect(Object.keys((await readListed(bench.dir))?.files ?? {})).toEqual([PERMITS, TICKETS]);
    expect(bench.control.job('sitemaps')).toMatchObject({
      failures: 1,
      lastError: expect.stringMatching(/^1 of 3 sitemap files could not be read\. .*403/),
    });
    isDown = false;
    bench.now += 15 * MINUTE;
    bench.requests.length = 0;
    expect(await bench.sync()).toEqual({ expected: 3, held: [], read: 1 });
    expect(bench.requests).toEqual(['/sitemap.xml.gz', AREAS]);
  });

  it.each(UNUSABLE)('because it %s keeps its last set and date', async (_name, answer) => {
    const { bench, before } = await openReadSite();
    bench.answers.set(AREAS, answer);
    await expect(bench.sync()).rejects.toEqual(failure('sitemap_incomplete'));
    expect(bench.requests).toEqual([INDEX, PERMITS, AREAS, TICKETS]); // not asked for twice
    expect((await storedPages(bench)).files).toEqual({
      [PERMITS]: readAt(bench.now, ['/permits/233273']),
      [AREAS]: before.files[AREAS],
      [TICKETS]: readAt(bench.now, ['/ticket/234640/ticket/1']),
    });
    expect(bench.control.job('sitemaps').lastError).toContain(AREAS);
  });
});

describe('a file that comes out much smaller', () => {
  const permits = (count: number) => Array.from({ length: count }, (_, n) => `/permits/${n}`);
  /** The permits as stored after a check on each day, with this many of them in turn. */
  const checkDaily = async (bench: SiteBench, ...counts: number[]) => {
    const stored: (ListedFile | undefined)[] = [];
    for (const count of counts) {
      bench.files[PERMITS] = permits(count);
      const { held } = await bench.sync();
      const file = (await storedPages(bench)).files[PERMITS];
      expect(held).toEqual(file?.heldCount === undefined ? [] : [PERMITS]);
      stored.push(file);
      bench.now += DAY;
    }
    return stored;
  };
  const day = (n: number) => new Date(START + n * DAY).toISOString();

  it('once keeps its last set, and is forgotten when it is back', async () => {
    const bench = await openSite();
    expect(await checkDaily(bench, 10, 4, 10)).toEqual([
      { checkedAt: day(0), readAt: day(0), paths: permits(10) },
      { checkedAt: day(1), readAt: day(0), paths: permits(10), heldCount: 4 },
      { checkedAt: day(2), readAt: day(2), paths: permits(10) },
    ]);
    expect(bench.logged).toEqual([
      ['warning', expect.any(String), { path: PERMITS, before: 10, now: 4 }],
    ]);
    // So the next time counts as the first again.
    const [again] = await checkDaily(bench, 4);
    expect(again).toMatchObject({ paths: permits(10), heldCount: 4 });
  });

  it('twice in a row is taken at its new size', async () => {
    const bench = await openSite();
    const stored = await checkDaily(bench, 10, 4, 4, 1);
    expect(stored.slice(2)).toEqual([
      { checkedAt: day(2), readAt: day(2), paths: permits(4) },
      // Under half of four: held back once like any other.
      { checkedAt: day(3), readAt: day(2), paths: permits(4), heldCount: 1 },
    ]);
  });

  it('down to nothing is held back once as well', async () => {
    const bench = await openSite();
    const [, held, taken] = await checkDaily(bench, 1, 0, 0);
    expect(held).toMatchObject({ paths: permits(1), heldCount: 0 });
    expect(taken).toMatchObject({ paths: [], readAt: day(2) });
  });

  it('by exactly half is taken at once', async () => {
    const bench = await openSite();
    const [, halved] = await checkDaily(bench, 10, 5);
    expect(halved).toEqual({ checkedAt: day(1), readAt: day(1), paths: permits(5) });
  });

  it('waits for the next day’s check, not for the next try at another file', async () => {
    const bench = await openSite();
    await checkDaily(bench, 10);
    bench.files[PERMITS] = permits(4);
    bench.answers.set(AREAS, () => new Response(null, { status: 503 }));
    await expect(bench.sync()).rejects.toEqual(failure('sitemap_incomplete'));
    const { files } = await storedPages(bench);
    expect(files[PERMITS]).toMatchObject({ paths: permits(10), heldCount: 4 });

    bench.answers.clear();
    bench.requests.length = 0;
    bench.now += 15 * MINUTE;
    expect(await bench.sync()).toEqual({ expected: 3, held: [], read: 1 });
    expect(bench.requests).toEqual([INDEX, AREAS]);
    expect((await storedPages(bench)).files[PERMITS]).toEqual(files[PERMITS]);
  });
});

describe('a pass that is stopped', () => {
  const reason = new Error('The server stopped.');

  it.each([
    [
      'during a request',
      (bench: SiteBench) =>
        bench.answers.set(AREAS, () => {
          bench.stop.abort(reason);
          return packed('<urlset></urlset>');
        }),
      [INDEX, PERMITS, AREAS],
    ],
    [
      'during a wait',
      (bench: SiteBench) => {
        bench.sleep = async (_ms, signal) => {
          if (bench.requests.length === 2) bench.stop.abort(reason);
          signal.throwIfAborted();
        };
      },
      [INDEX, PERMITS],
    ],
  ])(
    '%s keeps what it has read, and the next one asks for the rest',
    async (_when, stopIt, asked) => {
      const bench = await openSite();
      stopIt(bench);
      await expect(bench.sync()).rejects.toBe(reason);
      expect(bench.requests).toEqual(asked);
      expect(await storedPages(bench)).toEqual({
        schemaVersion: SCHEMA_VERSION,
        expected: [PERMITS, AREAS, TICKETS],
        files: { [PERMITS]: readAt(START, ['/permits/233273']) },
      });
      // Nothing failed, so the next pass is due at once, and free to start.
      expect(bench.control.job('sitemaps')).toEqual({ failures: 0 });
      expect(bench.control.leaseExpiry('sitemaps')).toBeUndefined();

      bench.answers.clear();
      bench.sleep = () => Promise.resolve();
      bench.stop = new AbortController();
      bench.requests.length = 0;
      expect(await bench.sync()).toEqual({ expected: 3, held: [], read: 2 });
      expect(bench.requests).toEqual([INDEX, AREAS, TICKETS]);
    },
  );

  it('before it starts asks for nothing', async () => {
    const bench = await openSite();
    bench.stop.abort(reason);
    await expect(bench.sync()).rejects.toBe(reason);
    expect(bench.requests).toEqual([]);
    expect(readdirSync(bench.dir).filter((name) => name.startsWith('listed'))).toEqual([]);
  });
});

describe('a pass that was killed', () => {
  it('holds the next one off for two minutes, which then cleans up and goes on', async () => {
    const bench = await openSite();
    writeListed(bench.dir, {
      schemaVersion: SCHEMA_VERSION,
      expected: [PERMITS, AREAS, TICKETS],
      files: { [PERMITS]: readAt(START, ['/permits/233273']) },
    });
    writeFileSync(
      join(bench.dir, 'listed.json.4242.tmp'),
      `{"schemaVersion":${SCHEMA_VERSION},"exp`,
    );
    expect(bench.other.claimLease('sitemaps', 'killed')).toBe(true);

    bench.now += 2 * MINUTE - 1;
    await expect(bench.sync()).rejects.toEqual(failure('lease_held'));
    expect(bench.requests).toEqual([]);
    expect(bench.control.job('sitemaps')).toEqual({ failures: 0 });

    bench.now += 1;
    expect(await bench.sync()).toEqual({ expected: 3, held: [], read: 2 });
    expect(bench.requests).toEqual([INDEX, AREAS, TICKETS]);
    expect(readdirSync(bench.dir).filter((name) => name.startsWith('listed'))).toEqual([
      'listed.json',
    ]);
  });
});

describe('a folder that can’t be written', () => {
  it('ends the pass with that reason instead of asking for the rest', async () => {
    const bench = await openSite((path) => {
      if (path === PERMITS) chmodSync(bench.dir, 0o500);
      return;
    });
    onTestFinished(() => chmodSync(bench.dir, 0o700));
    await expect(bench.sync()).rejects.toMatchObject({ code: 'EACCES' });
    expect(bench.requests).toEqual(['/sitemap.xml.gz', PERMITS]);
  });
});

describe('page lists read while the clock ran ahead', () => {
  it('are read again as soon as it is right, and then once a day', async () => {
    const bench = await openSite();
    bench.now = START + 365 * DAY;
    expect((await bench.sync()).read).toBe(3);
    bench.now = START;
    expect((await bench.sync()).read).toBe(3);
    bench.now += DAY - 1;
    expect((await bench.sync()).read).toBe(0);
    bench.now += 1;
    expect((await bench.sync()).read).toBe(3);
    expect((await readListed(bench.dir))?.files[PERMITS]?.readAt).toBe('2026-12-23T06:00:00.000Z');
  });
});

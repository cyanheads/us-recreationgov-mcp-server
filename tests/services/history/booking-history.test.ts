/**
 * @fileoverview Tests for the reader of the packaged booking history: what it
 * answers from the real file, how it unpacks a small one written here, and that
 * a missing or damaged file stops the first call that needs it.
 * @module tests/services/history/booking-history.test
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type BookingHistoryFile,
  getHistory,
  historyPeriod,
  loadBookingHistory,
  totalBookings,
} from '@/services/history/booking-history.js';
import { tempDir } from '../../fixtures/temp-dir.js';

const ENCHANTMENTS = '233273';
const PINEGROVE = '232147';
const MAMMOTH_CAVE = '234640';
const ROGUE_RIVER = '251982';
const NORTH_PINES = '232449';

/** A facility with one camping month of 12 bookings. */
const CAMP: BookingHistoryFile['facilities'][number] = {
  id: '100',
  name: 'Camp',
  reservations: [
    { type: 'CAMPING', months: [['2026-05', 12, [0, 1, 2, 3, 4], 2, [['2026-04-01', 5]]]] },
  ],
};

/** A small history file, with some of its content replaced. */
const smallFile = (changes: Record<string, unknown> = {}) => ({
  fiscalYear: 2026,
  arrivalsFrom: '2025-10-01',
  arrivalsTo: '2026-09-30',
  source: { etag: 'abc-1' },
  facilities: [CAMP],
  ...changes,
});

/** Writes bytes, or JSON the way the package ships it, and returns the path. */
function write(content: Buffer | object): string {
  const file = join(tempDir(), 'history.json.gz');
  writeFileSync(file, Buffer.isBuffer(content) ? content : gzipSync(JSON.stringify(content)));
  return file;
}

describe('the packaged history', () => {
  it('names the year it covers', () => {
    expect(historyPeriod()).toEqual({
      fiscalYear: 2025,
      arrivalsFrom: '2024-10-01',
      arrivalsTo: '2025-09-30',
    });
  });

  it('puts the Enchantments’ permits beside the applications for them', () => {
    const history = getHistory(ENCHANTMENTS);
    expect(history).toMatchObject({
      facilityId: ENCHANTMENTS,
      name: 'Enchantment Permit Area Advanced Lottery',
    });
    // The table in docs/design.md, whose applications add up to 37,851.
    expect(history?.lottery?.applications).toBe(37_851);
    expect(history?.lottery?.byMonth).toEqual(
      (
        [
          ['2024-10', 1_877, 753, '2024-02-15', '2024-03-01'],
          ['2025-05', 954, 524, '2025-02-15', '2025-03-02'],
          ['2025-06', 4_260, 865, '2025-02-15', '2025-03-02'],
          ['2025-07', 11_920, 767, '2025-02-15', '2025-03-02'],
          ['2025-08', 12_214, 774, '2025-02-15', '2025-03-02'],
          ['2025-09', 6_626, 773, '2025-02-15', '2025-03-02'],
        ] as const
      ).map(([month, applications, permitsIssued, firstApplied, lastApplied]) => ({
        month,
        applications,
        permitsIssued,
        firstApplied,
        lastApplied,
      })),
    );
  });

  it('says nothing about permits for a lottery whose permits the source lacks', () => {
    const history = getHistory(ROGUE_RIVER);
    expect(history?.reservations).toEqual([]);
    expect(history?.lottery?.applications).toBe(10_585);
    expect(history?.lottery?.byMonth).toHaveLength(6);
    for (const month of history?.lottery?.byMonth ?? []) {
      expect(month).not.toHaveProperty('permitsIssued');
    }
  });

  it('has the one draw for a time to book at North Pines, and no lottery for its sites', () => {
    const history = getHistory(NORTH_PINES);
    expect(history?.earlyAccessLotteries).toEqual([
      {
        bookingFrom: '2025-01-02',
        applications: 8_190,
        firstApplied: '2024-11-25',
        lastApplied: '2024-12-15',
      },
    ]);
    expect(history).not.toHaveProperty('lottery');
    expect(getHistory(ENCHANTMENTS)).not.toHaveProperty('earlyAccessLotteries');
  });

  it.each([
    ['Pinegrove', PINEGROVE, 1_512],
    ['Mammoth Cave', MAMMOTH_CAVE, 176_928],
    ['the Enchantments, applications left out', ENCHANTMENTS, 4_456],
    ['North Pines, applications left out', NORTH_PINES, 10_559],
  ])('adds up the bookings of %s', (_name, id, total) => {
    expect(totalBookings(id)).toBe(total);
  });

  it('gives no total, not 0, for a lottery without booking rows', () => {
    expect(totalBookings(ROGUE_RIVER)).toBeUndefined();
  });

  it.each(['999999999', '', ' 232147', '232147 ', '0232147', '__proto__', 'constructor'])(
    'knows nothing about %j',
    (id) => {
      expect(getHistory(id)).toBeUndefined();
      expect(totalBookings(id)).toBeUndefined();
    },
  );
});

describe('unpacking', () => {
  it('names every field of a described month', () => {
    const { facilities, period } = loadBookingHistory(write(smallFile()));
    expect(period).toEqual({
      fiscalYear: 2026,
      arrivalsFrom: '2025-10-01',
      arrivalsTo: '2026-09-30',
    });
    expect([...facilities]).toEqual([
      [
        '100',
        {
          facilityId: '100',
          name: 'Camp',
          reservations: [
            {
              inventoryType: 'CAMPING',
              month: '2026-05',
              bookings: 12,
              leadDays: { p10: 0, p25: 1, p50: 2, p75: 3, p90: 4 },
              medianNights: 2,
              busiestBookingDates: [{ date: '2026-04-01', count: 5 }],
            },
          ],
        },
      ],
    ]);
  });

  it('leaves out what a month or a facility doesn’t have, and keeps a stay of 0 nights', () => {
    const file = smallFile({
      facilities: [
        {
          id: '200',
          reservations: [
            {
              type: 'CAMPING',
              months: [
                ['2026-05', 9, null, null, []],
                ['2026-06', 10, null, 0, []],
              ],
            },
          ],
        },
      ],
    });
    // `toStrictEqual`, since a key that is there and undefined counts as data to a caller.
    expect(loadBookingHistory(write(file)).facilities.get('200')).toStrictEqual({
      facilityId: '200',
      reservations: [
        { inventoryType: 'CAMPING', month: '2026-05', bookings: 9 },
        { inventoryType: 'CAMPING', month: '2026-06', bookings: 10, medianNights: 0 },
      ],
    });
  });

  it('counts the permits and tickets of the same month as issued, and nothing else', () => {
    const month = (name: string, count: number) => [name, count, null, null, []];
    const file = smallFile({
      facilities: [
        {
          id: '300',
          reservations: [
            { type: 'CAMPING', months: [month('2026-05', 1), month('2026-08', 2)] },
            { type: 'PERMIT', months: [month('2026-05', 10), month('2026-06', 20)] },
            { type: 'TICKET', months: [month('2026-05', 100)] },
            { type: 'TIMED_ENTRY', months: [month('2026-05', 1_000)] },
            { type: 'VEHICLE_PERMIT', months: [month('2026-05', 10_000)] },
          ],
          lottery: {
            months: [
              ['2026-05', 40, '2026-02-01', '2026-02-28'],
              ['2026-06', 9, null, null],
              ['2026-07', 11, '2026-02-01', '2026-02-02'],
              ['2026-08', 12, '2026-02-01', '2026-02-02'],
            ],
            dates: [
              ['2026-05-01', 40],
              ['2026-06-30', 32],
            ],
          },
        },
      ],
    });
    expect(loadBookingHistory(write(file)).facilities.get('300')?.lottery).toStrictEqual({
      applications: 72,
      byMonth: [
        {
          month: '2026-05',
          applications: 40,
          permitsIssued: 10_110,
          firstApplied: '2026-02-01',
          lastApplied: '2026-02-28',
        },
        { month: '2026-06', applications: 9, permitsIssued: 20 },
        {
          month: '2026-07',
          applications: 11,
          firstApplied: '2026-02-01',
          lastApplied: '2026-02-02',
        },
        {
          month: '2026-08',
          applications: 12,
          firstApplied: '2026-02-01',
          lastApplied: '2026-02-02',
        },
      ],
      byDate: [
        { date: '2026-05-01', count: 40 },
        { date: '2026-06-30', count: 32 },
      ],
    });
  });

  it('names the draws for a time to book, apart from bookings and permit lotteries', () => {
    const file = smallFile({
      facilities: [
        {
          ...CAMP,
          earlyAccess: [
            ['2025-12-01', 9, null, null],
            ['2026-01-02', 10, '2025-11-25', '2025-12-04'],
          ],
        },
        { id: '600', reservations: [], earlyAccess: [['2026-03-21', 1, null, null]] },
      ],
    });
    const { facilities } = loadBookingHistory(write(file));
    expect(facilities.get('100')?.earlyAccessLotteries).toStrictEqual([
      { bookingFrom: '2025-12-01', applications: 9 },
      {
        bookingFrom: '2026-01-02',
        applications: 10,
        firstApplied: '2025-11-25',
        lastApplied: '2025-12-04',
      },
    ]);
    expect(facilities.get('100')).not.toHaveProperty('lottery');
    expect(facilities.get('600')).toStrictEqual({
      facilityId: '600',
      reservations: [],
      earlyAccessLotteries: [{ bookingFrom: '2026-03-21', applications: 1 }],
    });
  });
});

describe('a file that can’t be trusted', () => {
  const camp = (months: unknown[]) => ({
    facilities: [{ id: '100', reservations: [{ type: 'CAMPING', months }] }],
  });

  it.each<[string, Record<string, unknown>]>([
    ['a facility key nobody declared', { facilities: [{ ...CAMP, customerzip: '98101' }] }],
    ['a root key nobody declared', { ordernumber: '1' }],
    [
      'an extra column in a month',
      camp([['2026-05', 12, [0, 1, 2, 3, 4], 2, [['2026-04-01', 5]], '98101']]),
    ],
    ['a negative lead time', camp([['2026-05', 12, [-1, 1, 2, 3, 4], 2, []]])],
    ['four percentiles', camp([['2026-05', 12, [1, 2, 3, 4], 2, []]])],
    [
      'four busiest dates',
      camp([['2026-05', 12, null, 2, Array.from({ length: 4 }, () => ['2026-04-01', 2])]]),
    ],
    ['a month of 0 bookings', camp([['2026-05', 0, null, null, []]])],
    ['a day where a month belongs', camp([['2026-05-01', 12, null, null, []]])],
    ['an empty list of draws', { facilities: [{ ...CAMP, earlyAccess: [] }] }],
    [
      'a draw of 0 applications',
      { facilities: [{ ...CAMP, earlyAccess: [['2026-01-02', 0, null, null]] }] },
    ],
    [
      'an extra column in a draw',
      { facilities: [{ ...CAMP, earlyAccess: [['2026-01-02', 1, null, null, '98101']] }] },
    ],
    ['no source', { source: undefined }],
    ['no facilities', { facilities: undefined }],
  ])('is refused for %s', (_case, changes) => {
    const file = write(smallFile(changes));
    expect(() => loadBookingHistory(file)).toThrow(expect.objectContaining({ name: 'ZodError' }));
  });
});

describe('the first call without a usable packaged file', () => {
  const packaged = new URL('../../../assets/booking-history.json.gz', import.meta.url);

  afterEach(() => {
    vi.doUnmock('node:fs');
    vi.resetModules();
  });

  /** A fresh copy of the module that finds `file` where the package has its history. */
  async function moduleReading(file: string) {
    const opened: string[] = [];
    vi.resetModules();
    vi.doMock('node:fs', async (importOriginal) => {
      const fs = await importOriginal<typeof import('node:fs')>();
      const read = (path: URL | string, ...rest: []) => {
        if (String(path) !== packaged.href) return fs.readFileSync(path, ...rest);
        opened.push(file);
        return fs.readFileSync(file, ...rest);
      };
      return { ...fs, default: { ...fs, readFileSync: read }, readFileSync: read };
    });
    const module = await import('@/services/history/booking-history.js');
    return { module, opened };
  }

  it('reads nothing until something is asked, and then once', async () => {
    const { module, opened } = await moduleReading(write(smallFile()));
    expect(opened).toEqual([]);
    expect(module.totalBookings('100')).toBe(12);
    expect(module.historyPeriod().fiscalYear).toBe(2026);
    expect(module.getHistory(PINEGROVE)).toBeUndefined();
    expect(opened).toHaveLength(1);
  });

  const whole = readFileSync(packaged);
  const damaged = Buffer.from(whole);
  damaged.fill(0, 10_000, 20_000);

  it.each<[string, () => string, RegExp]>([
    ['is missing', () => join(tempDir(), 'none.json.gz'), /ENOENT/],
    ['is empty', () => write(Buffer.alloc(0)), /unexpected end of file|Z_BUF_ERROR/i],
    ['was cut short', () => write(whole.subarray(0, 100_000)), /unexpected end of file/i],
    ['has damaged bytes', () => write(damaged), /invalid|incorrect/i],
    ['isn’t compressed', () => write(Buffer.from('{}')), /incorrect header check/i],
    ['holds text', () => write(gzipSync('<html>')), /JSON/],
    ['holds something else', () => write({ facilities: [] }), /fiscalYear/],
  ])('fails when it %s, and so does the next', async (_case, file, message) => {
    const { module } = await moduleReading(file());
    expect(() => module.getHistory(PINEGROVE)).toThrow(message);
    expect(() => module.totalBookings(PINEGROVE)).toThrow(message);
    expect(() => module.historyPeriod()).toThrow(message);
  });
});

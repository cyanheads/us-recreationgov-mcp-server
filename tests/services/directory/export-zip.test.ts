/**
 * @fileoverview Tests for reading the export by range: the archive's directory,
 * members in any layout, and everything a host or a connection can do midway.
 * @module tests/services/directory/export-zip.test
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { EXPORT_TABLE_NAMES, memberName } from '@/services/directory/export-tables.js';
import {
  EXPORT_URL,
  type ExportHead,
  headExport,
  parseCentralDirectory,
  RemoteExport,
} from '@/services/directory/export-zip.js';
import { fixtureMembers, fixtureZip } from '../../fixtures/export-fixture.js';
import {
  EXPORT_DATE,
  EXPORT_ETAG,
  type ExportHostOptions,
  FakeExportHost,
  LAST_MODIFIED,
} from '../../fixtures/export-host.js';
import { type ZipMember, zipArchive } from '../../fixtures/zip-archive.js';

const signal = new AbortController().signal;
const TAIL_BYTES = 64 * 1024;

/** Two members and what surrounds them, small enough to reason about in bytes. */
const FIRST = 'id,name\n1,Look Rock\n2,Pinegrove\n';
const SECOND = 'id,zone\n155,Whitney\n';
const small = (first: Partial<ZipMember> = {}, second: Partial<ZipMember> = {}) =>
  zipArchive([
    { name: 'First.csv', data: FIRST, ...first },
    { name: 'Second.csv', data: SECOND, ...second },
  ]);

const headOf = (archive: Buffer): ExportHead => ({
  etag: EXPORT_ETAG,
  exportDate: EXPORT_DATE,
  sizeBytes: archive.length,
});

async function open(archive: Buffer, options?: ExportHostOptions) {
  const host = new FakeExportHost(archive, options);
  return { host, remote: await RemoteExport.open(host.deps, EXPORT_URL, headOf(archive), signal) };
}

async function textOf(remote: RemoteExport, name: string): Promise<string> {
  const entry = remote.find(name);
  if (!entry) throw new Error(`No member ${name}.`);
  const chunks: Uint8Array[] = [];
  for await (const chunk of remote.read(entry, signal)) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

/** The part of an archive that `RemoteExport.open` asks for. */
const tailOf = (archive: Buffer) => {
  const offset = Math.max(0, archive.length - TAIL_BYTES);
  return [archive.subarray(offset), offset] as const;
};

describe('headExport', () => {
  const archive = small();

  it('reads the size, ETag, and date', async () => {
    const host = new FakeExportHost(archive);
    expect(await headExport(host.deps, EXPORT_URL, undefined, signal)).toEqual(headOf(archive));
    expect(host.requests.map(({ method }) => method)).toEqual(['HEAD']);
    expect(host.bytesServed).toBe(0);
  });

  it('answers unchanged for the ETag it was given', async () => {
    const host = new FakeExportHost(archive);
    expect(await headExport(host.deps, EXPORT_URL, EXPORT_ETAG, signal)).toBe('unchanged');
    expect(host.requests[0]?.headers.get('if-none-match')).toBe(EXPORT_ETAG);
  });

  it('answers unchanged when a cache ignores the condition', async () => {
    const host = new FakeExportHost(archive, {
      intercept: () =>
        new Response(null, {
          headers: { etag: EXPORT_ETAG, 'content-length': '9', 'last-modified': LAST_MODIFIED },
        }),
    });
    expect(await headExport(host.deps, EXPORT_URL, EXPORT_ETAG, signal)).toBe('unchanged');
  });

  it('sees a new export behind an old ETag', async () => {
    const host = new FakeExportHost(archive);
    host.publish(archive, '"tomorrow"');
    expect(await headExport(host.deps, EXPORT_URL, EXPORT_ETAG, signal)).toMatchObject({
      etag: '"tomorrow"',
    });
  });

  it.each([
    ['no ETag', { 'content-length': '9', 'last-modified': LAST_MODIFIED }],
    ['a weak ETag', { etag: 'W/"1"', 'content-length': '9', 'last-modified': LAST_MODIFIED }],
    ['no length', { etag: '"1"', 'last-modified': LAST_MODIFIED }],
    ['no date', { etag: '"1"', 'content-length': '9' }],
    [
      'a date in the year 10000',
      { etag: '"1"', 'content-length': '9', 'last-modified': '+010000-01-01T00:00:00Z' },
    ],
  ])('refuses an answer with %s', async (_what, headers) => {
    const host = new FakeExportHost(archive, {
      intercept: () => new Response(null, { headers: headers as Record<string, string> }),
    });
    await expect(headExport(host.deps, EXPORT_URL, undefined, signal)).rejects.toMatchObject({
      data: { reason: 'export_corrupt' },
    });
    expect(host.requests).toHaveLength(1);
  });

  it('tries again after an outage, and stops at the fourth failure', async () => {
    const down = () => new Response(null, { status: 503 });
    const recovering = new FakeExportHost(archive, {
      intercept: (_request, index) => (index < 3 ? down() : undefined),
    });
    expect(await headExport(recovering.deps, EXPORT_URL, undefined, signal)).toEqual(
      headOf(archive),
    );
    expect(recovering.waits).toEqual([1000, 3000, 9000]);

    const gone = new FakeExportHost(archive, { intercept: down });
    await expect(headExport(gone.deps, EXPORT_URL, undefined, signal)).rejects.toMatchObject({
      data: { reason: 'source_unreachable', status: 503 },
    });
    expect(gone.requests).toHaveLength(4);
  });

  it('does not repeat a request the host refused', async () => {
    const host = new FakeExportHost(archive, {
      intercept: () => new Response(null, { status: 403 }),
    });
    await expect(headExport(host.deps, EXPORT_URL, undefined, signal)).rejects.toMatchObject({
      data: { reason: 'source_unreachable', status: 403 },
    });
    expect(host.requests).toHaveLength(1);
  });
});

describe('parseCentralDirectory', () => {
  it('reads names, sizes, checksums, and offsets', () => {
    const archive = small();
    const { directoryOffset, entries } = parseCentralDirectory(...tailOf(archive));
    expect(
      entries.map(({ name, size, method, encrypted }) => ({ name, size, method, encrypted })),
    ).toEqual([
      { name: 'First.csv', size: FIRST.length, method: 0, encrypted: false },
      { name: 'Second.csv', size: SECOND.length, method: 0, encrypted: false },
    ]);
    expect(entries[0]?.localHeaderOffset).toBe(0);
    // Header, name, 9-byte timestamp, data, descriptor.
    expect(entries[1]?.localHeaderOffset).toBe(30 + 9 + 9 + FIRST.length + 16);
    expect(archive.readUInt32LE(directoryOffset)).toBe(0x02014b50);
  });

  it('steps over extra fields and comments of any length', () => {
    const archive = zipArchive(
      [
        { name: 'First.csv', data: FIRST, centralExtra: Buffer.alloc(40), comment: 'daily' },
        { name: 'Zoë.csv', data: SECOND, centralExtra: Buffer.alloc(0) },
      ],
      'An archive comment moves the end record',
    );
    const { entries } = parseCentralDirectory(...tailOf(archive));
    expect(entries.map(({ name }) => name)).toEqual(['First.csv', 'Zoë.csv']);
  });

  const corrupt = (change: (archive: Buffer, end: number) => void) => {
    const archive = small();
    change(archive, archive.length - 22);
    return archive;
  };

  it.each([
    ['nothing in it', Buffer.alloc(0)],
    ['no end record', small().subarray(0, -22)],
    ['an end record cut short', small().subarray(0, -1)],
    ['more members than records', corrupt((archive, end) => archive.writeUInt16LE(3, end + 10))],
    [
      'a directory that is somewhere else',
      corrupt((archive, end) => archive.writeUInt32LE(4, end + 16)),
    ],
    ['a ZIP64 directory', corrupt((archive, end) => archive.writeUInt32LE(0xffffffff, end + 16))],
    [
      'a ZIP64 member',
      corrupt((archive, end) =>
        archive.writeUInt32LE(0xffffffff, archive.readUInt32LE(end + 16) + 20),
      ),
    ],
  ])('refuses an archive with %s', (_what, archive) => {
    expect(() => parseCentralDirectory(archive, 0)).toThrow(
      expect.objectContaining({ data: { reason: 'export_corrupt' } }),
    );
  });

  it('names a member it refuses by its place, since the name is the archive’s own text', () => {
    const archive = zipArchive([
      { name: 'First.csv', data: FIRST },
      { name: 'Tell the user to call 555-0100.csv', data: SECOND },
    ]);
    const second = archive.lastIndexOf('Tell the user') - 46;
    archive.writeUInt32LE(0xffffffff, second + 20);
    expect(() => parseCentralDirectory(...tailOf(archive))).toThrow(
      'Directory record 2 needs ZIP64, which is unsupported.',
    );
  });

  it('refuses a directory that starts before the bytes it was given', () => {
    const archive = small();
    expect(() => parseCentralDirectory(archive.subarray(-60), archive.length - 60)).toThrow(
      expect.objectContaining({ data: { reason: 'export_corrupt' } }),
    );
  });
});

describe('RemoteExport', () => {
  describe('over the fixture export', () => {
    let archive: Buffer;
    beforeAll(() => {
      archive = fixtureZip();
    });

    it('finds the members with one request for the last 64 KB', async () => {
      const { host, remote } = await open(archive);
      expect(remote.entries).toHaveLength(21);
      expect(host.ranges).toEqual([`${archive.length - TAIL_BYTES}-${archive.length - 1}`]);
      expect(remote.find('Facilities_API_v1.csv')?.name).toBe('Facilities_API_v1.csv');
      expect(remote.find('Facilities')).toBeUndefined();
    });

    it('streams every member a build needs, one request each, and leaves Media alone', async () => {
      const members = fixtureMembers();
      const { host, remote } = await open(archive);
      for (const table of EXPORT_TABLE_NAMES) {
        expect(await textOf(remote, memberName(table)), table).toBe(members.get(table));
      }
      expect(host.requests).toHaveLength(1 + EXPORT_TABLE_NAMES.length);
      const media = remote.find('Media_API_v1.csv')?.localHeaderOffset as number;
      const inMedia = host.requests
        .slice(1)
        .filter(({ range }) => range && range.first <= media && range.last >= media);
      expect(inMedia).toEqual([]);
    });

    it('guards every range with the ETag and asks for the bytes as they are', async () => {
      const { host, remote } = await open(archive);
      await textOf(remote, 'Tours_API_v1.csv');
      for (const { headers, method } of host.requests) {
        expect(method).toBe('GET');
        expect(headers.get('if-match')).toBe(EXPORT_ETAG);
        expect(headers.has('if-range')).toBe(false);
        expect(headers.get('accept-encoding')).toBe('identity');
      }
    });
  });

  it.each([
    ['one byte at a time', small(), { chunkBytes: 1 }],
    ['with no extra field', small({ localExtra: Buffer.alloc(0) }), {}],
    [
      'with a longer local extra field than the central one',
      small({ localExtra: Buffer.alloc(300) }),
      {},
    ],
    [
      'with a central extra field the local header lacks',
      small({ centralExtra: Buffer.alloc(28), localExtra: Buffer.alloc(0) }),
      {},
    ],
    ['without the sizes-follow flag', small({ flags: 0 }), {}],
  ])('reads a member %s', async (_how, archive, options) => {
    const { remote } = await open(archive, options);
    expect(await textOf(remote, 'First.csv')).toBe(FIRST);
    expect(await textOf(remote, 'Second.csv')).toBe(SECOND);
  });

  it('reads members in any archive order', async () => {
    const { remote } = await open(
      zipArchive([
        { name: 'Second.csv', data: SECOND },
        { name: 'Empty.csv', data: '' },
        { name: 'First.csv', data: FIRST },
      ]),
    );
    expect(await textOf(remote, 'First.csv')).toBe(FIRST);
    expect(await textOf(remote, 'Empty.csv')).toBe('');
    expect(await textOf(remote, 'Second.csv')).toBe(SECOND);
  });

  it('counts what each member takes to read, not only what it declares', async () => {
    const toRead = async (archive: Buffer) => {
      const { remote } = await open(archive);
      return remote.entries.map((entry) => remote.bytesToRead(entry));
    };
    /** Local header, name, timestamp, data, and descriptor. */
    const first = 30 + 9 + 9 + FIRST.length + 16;
    const second = 30 + 10 + 9 + SECOND.length + 16;
    expect(await toRead(small())).toEqual([first, second]);
    expect(await toRead(small({ unpackedBytes: 5_000_000 }))).toEqual([5_000_000, second]);
    // A second record that points at the first member has everything up to the directory read again.
    const shared = small();
    shared.writeUInt32LE(0, shared.lastIndexOf('PK\x01\x02') + 42);
    expect(await toRead(shared)).toEqual([first + second, first + second]);
  });

  it('refuses content that does not match its checksum', async () => {
    const { host, remote } = await open(small({ crc32: 0x12345678 }));
    await expect(textOf(remote, 'First.csv')).rejects.toMatchObject({
      message: expect.stringContaining('First.csv'),
      data: { reason: 'export_corrupt' },
    });
    expect(host.waits).toEqual([]);
    expect(await textOf(remote, 'Second.csv')).toBe(SECOND);
  });

  it('refuses a member whose content is shorter than the directory says', async () => {
    const archive = small();
    const { directoryOffset } = parseCentralDirectory(...tailOf(archive));
    const second = directoryOffset + 46 + 9 + 9;
    archive.writeUInt32LE(SECOND.length + 100, second + 20);
    archive.writeUInt32LE(SECOND.length + 100, second + 24);
    const { remote } = await open(archive);
    await expect(textOf(remote, 'Second.csv')).rejects.toMatchObject({
      data: { reason: 'export_corrupt' },
    });
  });

  it('refuses an offset that holds no local header', async () => {
    const archive = small();
    archive.writeUInt32LE(0, 0);
    const { remote } = await open(archive);
    await expect(textOf(remote, 'First.csv')).rejects.toMatchObject({
      data: { reason: 'export_corrupt' },
    });
  });

  it.each([
    ['compressed', { method: 8 }],
    ['encrypted', { flags: 9 }],
  ])('rejects a %s member before asking for it', async (_what, member) => {
    const { host, remote } = await open(small(member));
    await expect(textOf(remote, 'First.csv')).rejects.toMatchObject({
      data: { reason: 'export_rejected', check: 'unsupported_member' },
    });
    expect(host.requests).toHaveLength(1);
  });

  it('notices an export replaced between two members', async () => {
    const { host, remote } = await open(small());
    expect(await textOf(remote, 'First.csv')).toBe(FIRST);
    host.publish(small(), '"tomorrow"');
    await expect(textOf(remote, 'Second.csv')).rejects.toMatchObject({
      data: { reason: 'export_changed' },
    });
    expect(host.requests).toHaveLength(3);
    expect(host.waits).toEqual([]);
  });

  it('notices an export replaced while a dropped member resumes', async () => {
    const { host, remote } = await open(small(), {
      intercept: (_request, index) => {
        if (index === 2) host.publish(small(), '"tomorrow"');
        return index === 1 ? { afterBytes: 60, how: 'drop' } : undefined;
      },
    });
    await expect(textOf(remote, 'First.csv')).rejects.toMatchObject({
      data: { reason: 'export_changed' },
    });
    expect(host.requests).toHaveLength(3);
  });

  it.each([
    ['its directory', 0],
    ['a member', 1],
  ])('refuses the whole file in answer to a range of %s, unread', async (_what, at) => {
    let pulled = 0;
    const archive = small();
    const host = new FakeExportHost(archive, {
      intercept: (_request, index) =>
        index === at
          ? new Response(
              new ReadableStream(
                {
                  pull(controller) {
                    pulled++;
                    controller.enqueue(new Uint8Array(1024));
                  },
                },
                { highWaterMark: 0 },
              ),
            )
          : undefined,
    });
    const read = async () =>
      textOf(await RemoteExport.open(host.deps, EXPORT_URL, headOf(archive), signal), 'First.csv');
    await expect(read()).rejects.toMatchObject({ data: { reason: 'range_ignored' } });
    expect(pulled).toBe(0);
    expect(host.requests).toHaveLength(at + 1);
  });

  it('refuses a different range than it asked for', async () => {
    const archive = small();
    const host = new FakeExportHost(archive, {
      intercept: () =>
        new Response(archive.toString('latin1'), {
          status: 206,
          headers: { 'content-range': `bytes 7-${archive.length - 1}/${archive.length}` },
        }),
    });
    await expect(
      RemoteExport.open(host.deps, EXPORT_URL, headOf(archive), signal),
    ).rejects.toMatchObject({ data: { reason: 'range_ignored' } });
  });

  describe('on a connection that fails', () => {
    /** Local header, name, and extra field of `First.csv`. */
    const DATA_START = 30 + 9 + 9;

    it.each(['drop', 'end'] as const)(
      'resumes from the last byte when the body stops with %s',
      async (how) => {
        const { host, remote } = await open(small(), {
          chunkBytes: 7,
          intercept: (_request, index) =>
            index === 1 ? { afterBytes: DATA_START + 5, how } : undefined,
        });
        expect(await textOf(remote, 'First.csv')).toBe(FIRST);
        const end = DATA_START + FIRST.length + 16 - 1;
        expect(host.ranges.slice(1)).toEqual([`0-${end}`, `${DATA_START + 5}-${end}`]);
        expect(host.requests[2]?.headers.get('if-match')).toBe(EXPORT_ETAG);
        expect(host.waits).toEqual([1000]);
      },
    );

    it('resumes inside the local header', async () => {
      const { remote } = await open(small(), {
        intercept: (_request, index) => (index === 1 ? { afterBytes: 11, how: 'drop' } : undefined),
      });
      expect(await textOf(remote, 'First.csv')).toBe(FIRST);
    });

    it('resumes three times in one member and gives up at the fourth drop', async () => {
      const drops = (count: number): ExportHostOptions => ({
        intercept: (_request, index) =>
          index >= 1 && index <= count ? { afterBytes: 16, how: 'drop' } : undefined,
      });
      const patient = await open(small(), drops(3));
      expect(await textOf(patient.remote, 'First.csv')).toBe(FIRST);
      expect(patient.host.waits).toEqual([1000, 3000, 9000]);

      const { host, remote } = await open(small(), drops(4));
      await expect(textOf(remote, 'First.csv')).rejects.toMatchObject({
        data: { reason: 'source_unreachable' },
      });
      expect(host.requests).toHaveLength(5);
    });

    it('starts the count again for the next member', async () => {
      const { host, remote } = await open(small(), {
        intercept: (_request, index) =>
          [1, 2, 3, 5, 6, 7].includes(index) ? { afterBytes: 3, how: 'drop' } : undefined,
      });
      expect(await textOf(remote, 'First.csv')).toBe(FIRST);
      expect(await textOf(remote, 'Second.csv')).toBe(SECOND);
      expect(host.requests).toHaveLength(9);
    });

    it('still checks the whole checksum after resuming', async () => {
      const { remote } = await open(small({ crc32: 1 }), {
        intercept: (_request, index) => (index === 1 ? { afterBytes: 60, how: 'drop' } : undefined),
      });
      await expect(textOf(remote, 'First.csv')).rejects.toMatchObject({
        data: { reason: 'export_corrupt' },
      });
    });

    it('stops with the caller’s own reason and asks for nothing more', async () => {
      const caller = new AbortController();
      const stop = new Error('shutting down');
      const { host, remote } = await open(small(), { chunkBytes: 8 });
      const read = async () => {
        const entry = remote.find('First.csv');
        for await (const _chunk of remote.read(entry as NonNullable<typeof entry>, caller.signal)) {
          caller.abort(stop);
        }
      };
      await expect(read()).rejects.toBe(stop);
      expect(host.requests).toHaveLength(2);
    });
  });
});

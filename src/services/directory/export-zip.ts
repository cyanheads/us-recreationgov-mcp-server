/**
 * @fileoverview Reads members of the RIDB export without downloading the whole
 * archive. The members are stored uncompressed, so each is one byte range. Every
 * range carries `If-Match`, which turns an export replaced mid-read into a 412
 * with a tiny body instead of a mix of two days.
 * @module services/directory/export-zip
 */

import { crc32 } from 'node:zlib';
import { buildFailure, exportRejected } from './build-errors.js';
import { type HttpDeps, send, unexpectedStatus, waitToRetry } from './http-client.js';

/** The RIDB daily export. */
export const EXPORT_URL = 'https://ridb.recreation.gov/downloads/RIDBFullExport_V1_CSV.zip';

const END_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_RECORD_BYTES = 22;
const CENTRAL_RECORD_BYTES = 46;
const LOCAL_HEADER_BYTES = 30;
const ENCRYPTED_FLAG = 1;
/** A field holding this value means the real one is in a ZIP64 record. */
const ZIP64_MARKER = 0xffffffff;
/** Holds the end record, its longest comment, and a central directory of this size many times over. */
const TAIL_BYTES = 64 * 1024;

/** One member, from the central directory. Local headers of this archive hold no sizes. */
export interface ZipEntry {
  compressedSize: number;
  crc32: number;
  encrypted: boolean;
  localHeaderOffset: number;
  /** 0 is stored, 8 is deflated. */
  method: number;
  name: string;
  size: number;
}

/**
 * Reads the end record and central directory from an archive's last bytes.
 *
 * @param tail - The archive from byte `tailOffset` to its end.
 * @returns The members, and where the central directory starts in the archive.
 * @throws {McpError} `export_corrupt` when either is missing, malformed, or ZIP64.
 */
export function parseCentralDirectory(
  tail: Buffer,
  tailOffset: number,
): { directoryOffset: number; entries: ZipEntry[] } {
  let end = tail.length - END_RECORD_BYTES;
  while (end >= 0 && tail.readUInt32LE(end) !== END_SIGNATURE) end--;
  if (end < 0) throw buildFailure('export_corrupt', 'The archive has no end record.');
  const count = tail.readUInt16LE(end + 10);
  const directoryOffset = tail.readUInt32LE(end + 16);
  let cursor = directoryOffset - tailOffset;
  if (directoryOffset === ZIP64_MARKER || cursor < 0) {
    throw buildFailure('export_corrupt', 'The archive has an unsupported directory layout.');
  }
  const entries: ZipEntry[] = [];
  for (let index = 0; index < count; index++) {
    if (cursor + CENTRAL_RECORD_BYTES > end || tail.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
      throw buildFailure('export_corrupt', `Directory record ${index + 1} is malformed.`);
    }
    const nameLength = tail.readUInt16LE(cursor + 28);
    const name = tail.toString(
      'utf8',
      cursor + CENTRAL_RECORD_BYTES,
      cursor + CENTRAL_RECORD_BYTES + nameLength,
    );
    const entry: ZipEntry = {
      name,
      encrypted: (tail.readUInt16LE(cursor + 8) & ENCRYPTED_FLAG) !== 0,
      method: tail.readUInt16LE(cursor + 10),
      crc32: tail.readUInt32LE(cursor + 16),
      compressedSize: tail.readUInt32LE(cursor + 20),
      size: tail.readUInt32LE(cursor + 24),
      localHeaderOffset: tail.readUInt32LE(cursor + 42),
    };
    if (entry.compressedSize === ZIP64_MARKER || entry.localHeaderOffset === ZIP64_MARKER) {
      // By its place: failures are recorded and shown, and this name is whatever the archive says.
      throw buildFailure(
        'export_corrupt',
        `Directory record ${index + 1} needs ZIP64, which is unsupported.`,
      );
    }
    entries.push(entry);
    cursor +=
      CENTRAL_RECORD_BYTES +
      nameLength +
      tail.readUInt16LE(cursor + 30) +
      tail.readUInt16LE(cursor + 32);
  }
  return { directoryOffset, entries };
}

/** The export's identity, from its headers. */
export interface ExportHead {
  etag: string;
  /** YYYY-MM-DD, UTC, from Last-Modified. */
  exportDate: string;
  sizeBytes: number;
}

/**
 * Asks for the export's headers only.
 *
 * @param knownEtag - Sent as `If-None-Match`, so an unchanged export answers 304.
 * @returns `unchanged` when the export still has `knownEtag`.
 */
export async function headExport(
  deps: HttpDeps,
  url: string,
  knownEtag: string | undefined,
  signal: AbortSignal,
): Promise<ExportHead | 'unchanged'> {
  for (let attempt = 0; ; attempt++) {
    try {
      const exchange = await send(
        deps,
        url,
        {
          method: 'HEAD',
          headers: {
            'accept-encoding': 'identity',
            ...(knownEtag && { 'if-none-match': knownEtag }),
          },
        },
        signal,
      );
      exchange.close();
      const { response } = exchange;
      if (response.status === 304) return 'unchanged';
      if (response.status !== 200) throw unexpectedStatus(url, response);
      const head = readHead(response.headers);
      return head.etag === knownEtag ? 'unchanged' : head;
    } catch (error) {
      if (!(await waitToRetry(deps, error, attempt, signal))) throw error;
    }
  }
}

function readHead(headers: Headers): ExportHead {
  const etag = headers.get('etag');
  const sizeBytes = Number(headers.get('content-length'));
  const modified = Date.parse(headers.get('last-modified') ?? '');
  // Up to the last day with a four-digit year, which is all a pointer's date can say.
  const isDated = modified >= 0 && modified < Date.UTC(10_000, 0);
  // `If-Match` compares strongly, so a weak validator can't protect the ranges.
  if (!etag || etag.startsWith('W/') || !(sizeBytes > 0) || !isDated) {
    throw buildFailure(
      'export_corrupt',
      'The export is missing a strong ETag, a length, or a modification date.',
    );
  }
  return { etag, sizeBytes, exportDate: new Date(modified).toISOString().slice(0, 10) };
}

/** An export opened for reading members, pinned to one ETag. */
export class RemoteExport {
  readonly entries: readonly ZipEntry[];
  readonly #deps: HttpDeps;
  readonly #directoryOffset: number;
  readonly #etag: string;
  readonly #url: string;

  private constructor(
    deps: HttpDeps,
    url: string,
    etag: string,
    directory: { directoryOffset: number; entries: ZipEntry[] },
  ) {
    this.#deps = deps;
    this.#url = url;
    this.#etag = etag;
    this.#directoryOffset = directory.directoryOffset;
    this.entries = directory.entries;
  }

  /** Reads the central directory of the export that `head` describes. */
  static async open(
    deps: HttpDeps,
    url: string,
    head: ExportHead,
    signal: AbortSignal,
  ): Promise<RemoteExport> {
    const tailOffset = Math.max(0, head.sizeBytes - TAIL_BYTES);
    const chunks: Uint8Array[] = [];
    const range = readRange(deps, url, head.etag, tailOffset, head.sizeBytes, signal);
    for await (const chunk of range) chunks.push(chunk);
    return new RemoteExport(
      deps,
      url,
      head.etag,
      parseCentralDirectory(Buffer.concat(chunks), tailOffset),
    );
  }

  /** The member with this file name, or undefined. */
  find(name: string): ZipEntry | undefined {
    return this.entries.find((entry) => entry.name === name);
  }

  /**
   * Bytes that reading a member may take: what it declares, or its range when
   * that is longer, as with a gap after it or two records for one member.
   */
  bytesToRead(entry: ZipEntry): number {
    return Math.max(entry.size, this.#endOf(entry) - entry.localHeaderOffset);
  }

  /** Where the range of a member ends. Its header's length isn't known, so that is where the next one starts. */
  #endOf(entry: ZipEntry): number {
    return Math.min(
      this.#directoryOffset,
      ...this.entries
        .map(({ localHeaderOffset }) => localHeaderOffset)
        .filter((offset) => offset > entry.localHeaderOffset),
    );
  }

  /**
   * Streams one member's content in order, resuming after a dropped connection,
   * and checks its CRC32 at the end.
   *
   * @throws {McpError} `export_changed` when the export was replaced,
   *   `range_ignored` when the whole file came back, `export_corrupt` on a
   *   checksum or header mismatch, `export_rejected` for a compressed or
   *   encrypted member.
   */
  async *read(entry: ZipEntry, signal: AbortSignal): AsyncGenerator<Uint8Array> {
    if (entry.method !== 0 || entry.encrypted) {
      throw exportRejected(
        'unsupported_member',
        `${entry.name} is ${entry.encrypted ? 'encrypted' : 'compressed'}; only stored members can be read by range.`,
      );
    }
    let header: Buffer | undefined = Buffer.alloc(0);
    let remaining = entry.size;
    let checksum = 0;
    const range = readRange(
      this.#deps,
      this.#url,
      this.#etag,
      entry.localHeaderOffset,
      this.#endOf(entry),
      signal,
    );
    for await (let chunk of range) {
      if (header) {
        header = Buffer.concat([header, chunk]);
        const dataStart = localDataStart(header, entry.name);
        if (dataStart === undefined) continue;
        chunk = header.subarray(dataStart);
        header = undefined;
      }
      // Whatever follows the data (a data descriptor) is read and dropped, so the connection can be reused.
      if (remaining === 0 || chunk.length === 0) continue;
      const data = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      remaining -= data.length;
      checksum = crc32(data, checksum);
      yield data;
    }
    if (remaining > 0 || checksum !== entry.crc32) {
      throw buildFailure('export_corrupt', `${entry.name} doesn't match its checksum.`);
    }
  }
}

/** Where the member's data starts in bytes that begin at its local header, or undefined while too few are given. */
export function localDataStart(header: Buffer, name: string): number | undefined {
  if (header.length < LOCAL_HEADER_BYTES) return;
  if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
    throw buildFailure('export_corrupt', `${name} has no local header where one is expected.`);
  }
  const start = LOCAL_HEADER_BYTES + header.readUInt16LE(26) + header.readUInt16LE(28);
  return header.length >= start ? start : undefined;
}

/**
 * Streams bytes `start` up to but not including `end`, continuing from the last
 * byte received after a dropped connection.
 */
async function* readRange(
  deps: HttpDeps,
  url: string,
  etag: string,
  start: number,
  end: number,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  let position = start;
  for (let attempt = 0; position < end; ) {
    let exchange: Awaited<ReturnType<typeof send>> | undefined;
    try {
      exchange = await send(
        deps,
        url,
        {
          headers: {
            // A compressed answer would make the byte offsets meaningless.
            'accept-encoding': 'identity',
            'if-match': etag,
            range: `bytes=${position}-${end - 1}`,
          },
        },
        signal,
      );
      const { response } = exchange;
      if (response.status === 412) {
        throw buildFailure('export_changed', 'The export was replaced while it was being read.');
      }
      if (response.status === 200) {
        throw buildFailure(
          'range_ignored',
          'The host answered a range request with the whole file.',
        );
      }
      if (response.status !== 206) throw unexpectedStatus(url, response);
      if (!response.headers.get('content-range')?.startsWith(`bytes ${position}-`)) {
        throw buildFailure('range_ignored', 'The host answered with a different byte range.');
      }
      for await (const chunk of exchange.body()) {
        const wanted = chunk.length > end - position ? chunk.subarray(0, end - position) : chunk;
        position += wanted.length;
        yield wanted;
      }
      if (position < end) {
        throw buildFailure('source_unreachable', 'The connection closed before the range ended.');
      }
    } catch (error) {
      exchange?.close(); // before the wait, not after it
      if (!(await waitToRetry(deps, error, attempt, signal))) throw error;
      attempt++;
    } finally {
      exchange?.close();
    }
  }
}

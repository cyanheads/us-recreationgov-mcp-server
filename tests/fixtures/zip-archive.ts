/**
 * @fileoverview Packs a ZIP archive byte for byte like the RIDB export: members
 * stored uncompressed, flag bit 3 set, sizes and CRC32 only in the central
 * directory and in a data descriptor after the data, and a 9-byte timestamp in
 * the extra field. Each member can deviate, to build the archives a reader must
 * refuse.
 * @module tests/fixtures/zip-archive
 */

import { crc32 } from 'node:zlib';

/** One member, with overrides for what the archive claims about it. */
export interface ZipMember {
  /** Extra field of the central record. */
  centralExtra?: Buffer;
  /** Comment on the central record. */
  comment?: string;
  /** Replaces the real checksum. */
  crc32?: number;
  data: Buffer | string;
  /** General purpose flags; bit 3 (sizes follow the data) by default. */
  flags?: number;
  /** Extra field of the local header, which may differ from the central one. */
  localExtra?: Buffer;
  /** Compression method; 0 is stored. Only the header changes, never the data. */
  method?: number;
  name: string;
  /** Unpacked size, for data that is already deflated. The length of `data` by default. */
  unpackedBytes?: number;
}

const SIZES_FOLLOW_FLAG = 8;
/** The extended timestamp the export's packer writes: `UT`, 5 bytes, a flag, and a time. */
const TIMESTAMP_EXTRA = Buffer.from('5554050001dc73296b', 'hex');

/**
 * Packs the members in the order given.
 *
 * @param comment - Archive comment, which moves the end record away from the last byte.
 */
export function zipArchive(members: readonly ZipMember[], comment = ''): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;

  for (const member of members) {
    const name = Buffer.from(member.name, 'utf8');
    const data = typeof member.data === 'string' ? Buffer.from(member.data, 'utf8') : member.data;
    const checksum = member.crc32 ?? crc32(data);
    const flags = member.flags ?? SIZES_FOLLOW_FLAG;
    const method = member.method ?? 0;
    const localExtra = member.localExtra ?? TIMESTAMP_EXTRA;
    const centralExtra = member.centralExtra ?? TIMESTAMP_EXTRA;
    const memberComment = Buffer.from(member.comment ?? '', 'utf8');
    const unpackedBytes = member.unpackedBytes ?? data.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(localExtra.length, 28);

    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(checksum, 4);
    descriptor.writeUInt32LE(data.length, 8);
    descriptor.writeUInt32LE(unpackedBytes, 12);

    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(flags, 8);
    record.writeUInt16LE(method, 10);
    record.writeUInt32LE(checksum, 16);
    record.writeUInt32LE(data.length, 20);
    record.writeUInt32LE(unpackedBytes, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt16LE(centralExtra.length, 30);
    record.writeUInt16LE(memberComment.length, 32);
    record.writeUInt32LE(offset, 42);
    central.push(record, name, centralExtra, memberComment);

    const packed = [local, name, localExtra, data, descriptor];
    parts.push(...packed);
    offset += packed.reduce((sum, part) => sum + part.length, 0);
  }

  const directory = Buffer.concat(central);
  const archiveComment = Buffer.from(comment, 'utf8');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(members.length, 8);
  end.writeUInt16LE(members.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(archiveComment.length, 20);
  return Buffer.concat([...parts, directory, end, archiveComment]);
}

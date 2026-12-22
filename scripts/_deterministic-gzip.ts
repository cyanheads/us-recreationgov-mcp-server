/**
 * @fileoverview Gzip whose bytes depend only on the input and the runtime's
 * deflate, for the generated files committed under `assets/`.
 * @module scripts/_deterministic-gzip
 */

import { gzipSync } from 'node:zlib';

/** Byte 9 of a gzip header names the operating system that wrote it; 255 is "unknown". */
const OS_BYTE = 9;
const OS_UNKNOWN = 255;

/** Compresses at level 9 with no timestamp and no operating-system mark. */
export function deterministicGzip(text: string): Buffer {
  const bytes = gzipSync(text, { level: 9 });
  bytes.fill(0, 4, 8);
  bytes[OS_BYTE] = OS_UNKNOWN;
  return bytes;
}

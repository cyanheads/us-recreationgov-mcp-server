/**
 * @fileoverview Maintainer script: converts the Census Bureau's cartographic
 * boundary shapefile of the states into `assets/us-states.json.gz`.
 *
 * Input is `cb_2025_us_state_5m.zip` from
 * https://www2.census.gov/geo/tiger/GENZ2025/shp/ (US government work, public
 * domain). The same input gives the same bytes on the same runtime.
 *
 * Usage: `bun run scripts/build-state-boundaries.ts <path to the zip>`
 * @module scripts/build-state-boundaries
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { localDataStart, parseCentralDirectory } from '../src/services/directory/export-zip.js';
import {
  STATES,
  type StateBoundaries,
  StateBoundariesSchema,
} from '../src/services/directory/state-locator.js';
import { deterministicGzip } from './_deterministic-gzip.js';

/** Four decimals, about 11 m: finer than the 1:5,000,000 source. */
const SCALE = 10_000;
const POLYGON_SHAPE = 5;

/** Reads one member of a small local ZIP, stored or deflated. */
function readMember(zip: Buffer, extension: string): Buffer {
  const { entries } = parseCentralDirectory(zip, 0);
  const entry = entries.find(({ name }) => name.endsWith(extension));
  if (!entry) throw new Error(`The archive holds no ${extension} file.`);
  const local = zip.subarray(entry.localHeaderOffset);
  const start = localDataStart(local, entry.name);
  if (start === undefined) throw new Error(`${entry.name} is cut short.`);
  const data = local.subarray(start, start + entry.compressedSize);
  return entry.method === 0 ? data : inflateRawSync(data);
}

/** The two-letter code column of the attribute table, in record order. */
function readStateCodes(dbf: Buffer): string[] {
  const recordCount = dbf.readUInt32LE(4);
  const headerLength = dbf.readUInt16LE(8);
  const recordLength = dbf.readUInt16LE(10);
  let offset = 1; // each record opens with a deletion flag
  for (let field = 32; dbf[field] !== 0x0d; field += 32) {
    const name = dbf.toString('latin1', field, field + 11).replace(/\0.*$/s, '');
    const length = dbf[field + 16] as number;
    if (name === 'STUSPS') {
      return Array.from({ length: recordCount }, (_, index) => {
        const start = headerLength + index * recordLength + offset;
        return dbf.toString('latin1', start, start + length).trim();
      });
    }
    offset += length;
  }
  throw new Error('The attribute table has no STUSPS column.');
}

/** Delta-encodes one ring, dropping points that rounding made repeat. */
function encodeRing(shp: Buffer, start: number, end: number): number[] {
  const deltas: number[] = [];
  let previousX = 0;
  let previousY = 0;
  for (let offset = start; offset < end; offset += 16) {
    const x = Math.round(shp.readDoubleLE(offset) * SCALE);
    const y = Math.round(shp.readDoubleLE(offset + 8) * SCALE);
    if (deltas.length > 0 && x === previousX && y === previousY) continue;
    deltas.push(x - previousX, y - previousY);
    previousX = x;
    previousY = y;
  }
  return deltas;
}

/** Every polygon record's rings, in record order. */
function readPolygons(shp: Buffer): number[][][] {
  const shapes: number[][][] = [];
  for (let offset = 100; offset < shp.length; ) {
    const contentLength = shp.readInt32BE(offset + 4) * 2;
    const content = offset + 8;
    const shapeType = shp.readInt32LE(content);
    if (shapeType !== POLYGON_SHAPE) throw new Error(`Unexpected shape type ${shapeType}.`);
    const partCount = shp.readInt32LE(content + 36);
    const pointCount = shp.readInt32LE(content + 40);
    const parts = content + 44;
    const points = parts + partCount * 4;
    shapes.push(
      Array.from({ length: partCount }, (_, part) => {
        const from = shp.readInt32LE(parts + part * 4);
        const to = part + 1 < partCount ? shp.readInt32LE(parts + (part + 1) * 4) : pointCount;
        return encodeRing(shp, points + from * 16, points + to * 16);
      }),
    );
    offset = content + contentLength;
  }
  return shapes;
}

const zipPath = process.argv[2];
if (!zipPath) {
  throw new Error('Usage: bun run scripts/build-state-boundaries.ts <cb_2025_us_state_5m.zip>');
}
const zip = readFileSync(zipPath);
const codes = readStateCodes(readMember(zip, '.dbf'));
const shapes = readPolygons(readMember(zip, '.shp'));
if (codes.length !== shapes.length) throw new Error('Shape and attribute counts differ.');

const boundaries: StateBoundaries = StateBoundariesSchema.parse({
  source: `US Census Bureau cartographic boundary file ${basename(zipPath, '.zip')}`,
  scale: SCALE,
  states: codes
    .map((code, index) => ({ code, rings: shapes[index] }))
    .sort((a, b) => (a.code < b.code ? -1 : 1)),
} satisfies Record<keyof StateBoundaries, unknown>);
const expected = STATES.map(({ code }) => code).join();
const actual = boundaries.states.map(({ code }) => code).join();
if (actual !== expected) throw new Error(`Unexpected set of states: ${actual}`);

const output = fileURLToPath(new URL('../assets/us-states.json.gz', import.meta.url));
const bytes = deterministicGzip(JSON.stringify(boundaries));
writeFileSync(output, bytes);
console.log(
  `Wrote ${output}: ${boundaries.states.length} states, ${boundaries.states.reduce((sum, { rings }) => sum + rings.length, 0)} rings, ${bytes.length} bytes`,
);

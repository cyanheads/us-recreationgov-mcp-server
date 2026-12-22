/**
 * @fileoverview Tests for the maintainer script that packs the Census Bureau's
 * state shapefile. The shapefile here is made up: one square per state, so what
 * a ring must become can be written down.
 * @module tests/scripts/build-state-boundaries.test
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadStateLocator, STATES } from '@/services/directory/state-locator.js';
import { tempDir } from '../fixtures/temp-dir.js';
import { type ZipMember, zipArchive } from '../fixtures/zip-archive.js';
import { deflated, ScriptTree } from './script-tree.js';

type Point = readonly [lon: number, lat: number];
type Ring = readonly Point[];
interface Shape {
  code: string;
  rings: readonly Ring[];
}

/** A closed square with its south-west corner at a point. */
const square = (lon: number, lat: number, side = 1): Ring => [
  [lon, lat],
  [lon, lat + side],
  [lon + side, lat + side],
  [lon + side, lat],
  [lon, lat],
];

/** One square per state along the equator, in reverse order of their codes. */
const squares: readonly Shape[] = STATES.map(({ code }, index) => ({
  code,
  rings: [square(-170 + index * 3, 1)],
})).reverse();

/** Replaces one state's rings. */
const withRings = (code: string, rings: readonly Ring[]) =>
  squares.map((shape) => (shape.code === code ? { code, rings } : shape));

/** A main file: a 100-byte header, then a polygon record per shape. */
function shp(shapes: readonly Shape[], shapeType = 5): Buffer {
  const records = shapes.flatMap(({ rings }, index) => {
    const points = rings.flat();
    const content = Buffer.alloc(44 + rings.length * 4 + points.length * 16);
    content.writeInt32LE(shapeType, 0);
    content.writeInt32LE(rings.length, 36);
    content.writeInt32LE(points.length, 40);
    let firstPoint = 0;
    for (const [part, ring] of rings.entries()) {
      content.writeInt32LE(firstPoint, 44 + part * 4);
      firstPoint += ring.length;
    }
    const start = 44 + rings.length * 4;
    for (const [position, [lon, lat]] of points.entries()) {
      content.writeDoubleLE(lon, start + position * 16);
      content.writeDoubleLE(lat, start + position * 16 + 8);
    }
    const header = Buffer.alloc(8);
    header.writeInt32BE(index + 1, 0);
    header.writeInt32BE(content.length / 2, 4); // in 16-bit words
    return [header, content];
  });
  return Buffer.concat([Buffer.alloc(100), ...records]);
}

/** An attribute table with the code between two other columns. */
function dbf(codes: readonly string[], codeColumn = 'STUSPS'): Buffer {
  const columns = [
    { name: 'STATEFP', length: 2 },
    { name: codeColumn, length: 2 },
    { name: 'NAME', length: 12 },
  ];
  const descriptors = columns.map(({ name, length }) => {
    const descriptor = Buffer.alloc(32);
    descriptor.write(name, 0, 'latin1');
    descriptor.write('C', 11, 'latin1');
    descriptor[16] = length;
    return descriptor;
  });
  const recordLength = 1 + columns.reduce((sum, { length }) => sum + length, 0);
  const header = Buffer.alloc(32);
  header.writeUInt32LE(codes.length, 4);
  header.writeUInt16LE(32 + descriptors.length * 32 + 1, 8);
  header.writeUInt16LE(recordLength, 10);
  const records = codes.map((code) => Buffer.from(` 99${code}${'XX name'.padEnd(12)}`, 'latin1'));
  return Buffer.concat([header, ...descriptors, Buffer.from([0x0d]), ...records]);
}

const NAME = 'cb_2025_us_state_5m';
const membersOf = (shapes: readonly Shape[]): ZipMember[] => [
  deflated(`${NAME}.dbf`, dbf(shapes.map(({ code }) => code))),
  deflated(`${NAME}.shp`, shp(shapes)),
];

function writeZip(members: readonly ZipMember[]): string {
  const file = join(tempDir(), `${NAME}.zip`);
  writeFileSync(file, zipArchive(members));
  return file;
}

const newTree = () => new ScriptTree('build-state-boundaries.ts', 'us-states.json.gz');

interface Boundaries {
  scale: number;
  source: string;
  states: { code: string; rings: number[][] }[];
}

/** Runs the script and returns what it wrote. */
async function build(members: readonly ZipMember[]) {
  const tree = newTree();
  const printed = await tree.run(writeZip(members));
  const boundaries = tree.readJson() as Boundaries;
  const ringsOf = (code: string) => boundaries.states.find((state) => state.code === code)?.rings;
  return { boundaries, printed, ringsOf, tree };
}

describe('the state boundaries', () => {
  it('are sorted by code and name the file they came from', async () => {
    const { boundaries, printed, tree } = await build(membersOf(squares));
    expect(boundaries).toMatchObject({
      source: 'US Census Bureau cartographic boundary file cb_2025_us_state_5m',
      scale: 10_000,
    });
    expect(boundaries.states.map(({ code }) => code)).toEqual(STATES.map(({ code }) => code));
    expect(printed).toBe(
      `Wrote ${tree.output}: 56 states, 56 rings, ${readFileSync(tree.output).length} bytes`,
    );
    expect(tree.files()).toEqual(['us-states.json.gz']);
  });

  it('keep each state with its own shape, for the reader that uses them', async () => {
    const { tree } = await build(membersOf(squares));
    const locator = loadStateLocator(tree.output);
    for (const [index, { code }] of STATES.entries()) {
      expect(locator.stateAt({ lon: -169.5 + index * 3, lat: 1.5 }), code).toBe(code);
    }
  });

  it('are steps of a ten-thousandth of a degree from the ring’s first point', async () => {
    const { ringsOf } = await build(
      membersOf(withRings('AK', [square(-170, 1), square(-171.23456, 2.5, 0.5)])),
    );
    expect(ringsOf('AK')).toEqual([
      [-1_700_000, 10_000, 0, 10_000, 10_000, 0, 0, -10_000, -10_000, 0],
      [-1_712_346, 25_000, 0, 5_000, 5_000, 0, 0, -5_000, -5_000, 0],
    ]);
  });

  it('drop points that rounding makes repeat, and don’t add the rounding up', async () => {
    const steps = Array.from({ length: 10 }, (_, n): Point => [-170 + n * 0.00004, 1]);
    const { ringsOf } = await build(
      membersOf(withRings('AK', [[...steps, [-169, 2], [-169, 1], [-170, 1]]])),
    );
    // The last step ends 3.6 units from the first point, which rounds to 4.
    const [first = [], ...others] = ringsOf('AK') ?? [];
    expect(others).toEqual([]);
    expect(first).toEqual([
      ...[-1_700_000, 10_000],
      ...[1, 0, 1, 0, 1, 0, 1, 0],
      ...[9_996, 10_000, 0, -10_000, -10_000, 0],
    ]);
  });

  it('read stored members as well, and come out the same byte for byte', async () => {
    const packed = await build(membersOf(squares));
    const stored = await build([
      { name: 'other.txt', data: 'not this one' },
      { name: `${NAME}.shp`, data: shp(squares) },
      { name: `${NAME}.dbf`, data: dbf(squares.map(({ code }) => code)) },
    ]);
    expect(readFileSync(stored.tree.output).equals(readFileSync(packed.tree.output))).toBe(true);
  });
});

describe('the script stops, and leaves the packaged file alone, for', () => {
  async function refusal(args: readonly string[]): Promise<string> {
    const tree = newTree();
    writeFileSync(tree.output, 'the last good file');
    const error: unknown = await tree.run(...args).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    if (!(error instanceof Error)) throw new Error('The script ended without an error.');
    expect(readFileSync(tree.output, 'utf8')).toBe('the last good file');
    return error.message;
  }
  const codes = squares.map(({ code }) => code);
  const [table, shapes] = membersOf(squares) as [ZipMember, ZipMember];

  it.each<[string, ZipMember[], string]>([
    ['an archive without shapes', [table], 'The archive holds no .shp file.'],
    ['an archive without attributes', [shapes], 'The archive holds no .dbf file.'],
    [
      'attributes without the code column',
      [{ name: `${NAME}.dbf`, data: dbf(codes, 'STATENS') }, shapes],
      'The attribute table has no STUSPS column.',
    ],
    [
      'lines where polygons belong',
      [table, { name: `${NAME}.shp`, data: shp(squares, 3) }],
      'Unexpected shape type 3.',
    ],
    [
      'a shape without attributes',
      [table, { name: `${NAME}.shp`, data: shp([...squares, ...squares.slice(0, 1)]) }],
      'Shape and attribute counts differ.',
    ],
  ])('%s', async (_case, members, message) => {
    expect(await refusal([writeZip(members)])).toBe(message);
  });

  it('a set of 56 that isn’t the 50 states, DC, and five territories', async () => {
    const renamed = squares.map((shape) =>
      shape.code === 'WY' ? { ...shape, code: 'FM' } : shape,
    );
    expect(await refusal([writeZip(membersOf(renamed))])).toMatch(/^Unexpected set of states: AK,/);
  });

  it('a state too few', async () => {
    expect(await refusal([writeZip(membersOf(squares.slice(1)))])).toMatch(/56/);
  });

  it('a missing argument, naming the file it needs', async () => {
    expect(await refusal([])).toBe(
      'Usage: bun run scripts/build-state-boundaries.ts <cb_2025_us_state_5m.zip>',
    );
  });
});

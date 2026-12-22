/**
 * @fileoverview Holds the campsites' attributes and permitted equipment, which
 * the export keeps in members of their own, until each campsite's row is read.
 * There are 2.9 million such pairs built from about 2,000 distinct texts, so a
 * pair is kept as numbers. An array of strings per site takes some 100 MB more,
 * and the garbage collector lets the heap grow in proportion.
 * @module services/directory/site-pairs
 */

import { copyString } from './csv-parser.js';

export type Pair = readonly [name: string, value: string];

/** Per pair: the numbers of its two texts, then the position of the same site's previous pair. */
const CELLS_PER_PAIR = 3;

/** Name and value pairs by campsite. Each site's are taken out once. */
export class SitePairs {
  #cells: Uint32Array;
  /** Position of each site's latest pair, counted from 1 so that 0 can mean none. */
  readonly #latest = new Map<string, number>();
  readonly #numbers = new Map<string, number>();
  readonly #texts: string[] = [];
  #added = 0;
  #taken = 0;

  /** @param expected - Pairs to make room for at first; more fit too. */
  constructor(expected: number) {
    this.#cells = new Uint32Array(expected * CELLS_PER_PAIR);
  }

  /** Pairs no campsite has taken. */
  get remaining(): number {
    return this.#added - this.#taken;
  }

  add(siteId: string, name: string, value: string): void {
    const start = this.#added * CELLS_PER_PAIR;
    if (start === this.#cells.length) {
      const larger = new Uint32Array(Math.max(this.#cells.length * 2, CELLS_PER_PAIR));
      larger.set(this.#cells);
      this.#cells = larger;
    }
    const previous = this.#latest.get(siteId) ?? 0;
    this.#cells[start] = this.#numberOf(name);
    this.#cells[start + 1] = this.#numberOf(value);
    this.#cells[start + 2] = previous;
    this.#added++;
    this.#latest.set(previous === 0 ? copyString(siteId) : siteId, this.#added);
  }

  /** Removes a site's pairs and returns them in the order they were added. */
  take(siteId: string): Pair[] {
    const pairs: Pair[] = [];
    let position = this.#latest.get(siteId) ?? 0;
    this.#latest.delete(siteId);
    while (position > 0) {
      const start = (position - 1) * CELLS_PER_PAIR;
      pairs.push([this.#textAt(start), this.#textAt(start + 1)]);
      position = this.#cells[start + 2] as number;
    }
    this.#taken += pairs.length;
    return pairs.reverse();
  }

  #textAt(cell: number): string {
    return this.#texts[this.#cells[cell] as number] as string;
  }

  #numberOf(text: string): number {
    let number = this.#numbers.get(text);
    if (number === undefined) {
      const kept = copyString(text);
      number = this.#texts.push(kept) - 1;
      this.#numbers.set(kept, number);
    }
    return number;
  }
}

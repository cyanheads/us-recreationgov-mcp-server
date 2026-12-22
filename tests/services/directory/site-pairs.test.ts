/**
 * @fileoverview Tests for the store that holds campsites' name and value pairs
 * as numbers while an export loads: every pair comes out as it went in, whatever
 * the order, the number of pairs, or the number of distinct texts.
 * @module tests/services/directory/site-pairs.test
 */

import { describe, expect, it } from 'vitest';
import { SitePairs } from '@/services/directory/site-pairs.js';

describe('SitePairs', () => {
  it('gives each site its own pairs in the order they were added', () => {
    const pairs = new SitePairs(10);
    pairs.add('1', 'Shade', 'Yes');
    pairs.add('2', 'Shade', 'No');
    pairs.add('1', 'Site Length', '35');
    pairs.add('2', 'Pets Allowed', 'Yes');
    pairs.add('1', 'Pets Allowed', 'No');
    expect(pairs.take('2')).toEqual([
      ['Shade', 'No'],
      ['Pets Allowed', 'Yes'],
    ]);
    expect(pairs.take('1')).toEqual([
      ['Shade', 'Yes'],
      ['Site Length', '35'],
      ['Pets Allowed', 'No'],
    ]);
  });

  it('gives a site without rows nothing', () => {
    const pairs = new SitePairs(10);
    expect(pairs.take('1')).toEqual([]);
    pairs.add('1', 'Shade', 'Yes');
    expect(pairs.take('2')).toEqual([]);
    expect(pairs.remaining).toBe(1);
  });

  it('gives a site’s pairs out once, and counts those nobody took', () => {
    const pairs = new SitePairs(10);
    pairs.add('1', 'Shade', 'Yes');
    pairs.add('1', 'Site Length', '35');
    pairs.add('orphan', 'Shade', 'Yes');
    expect(pairs.remaining).toBe(3);
    expect(pairs.take('1')).toHaveLength(2);
    expect(pairs.take('1')).toEqual([]);
    expect(pairs.remaining).toBe(1);
    // What is added later starts a new list.
    pairs.add('1', 'Shade', 'No');
    expect(pairs.take('1')).toEqual([['Shade', 'No']]);
    expect(pairs.remaining).toBe(1);
  });

  it('keeps a repeated name twice, the later one last', () => {
    const pairs = new SitePairs(10);
    pairs.add('1', 'Shade', 'Yes');
    pairs.add('1', 'Shade', 'No');
    expect(pairs.take('1')).toEqual([
      ['Shade', 'Yes'],
      ['Shade', 'No'],
    ]);
  });

  it('takes any text for a site, a name, or a value', () => {
    const odd: [id: string, name: string, value: string][] = [
      ['', '', ''],
      ['__proto__', 'constructor', '__proto__'],
      ['AP22488', 'Señal \u{1F3D5}', 'Señal \u{1F3D5}'],
      [' AP22488', 'Shade ', ' Shade'],
    ];
    const pairs = new SitePairs(10);
    for (const pair of odd) pairs.add(...pair);
    expect(odd.map(([id]) => pairs.take(id))).toEqual(
      odd.map(([, name, value]) => [[name, value]]),
    );
  });

  it('makes room for more pairs than it was told to expect', () => {
    const pairs = new SitePairs(1);
    for (let n = 0; n < 100; n++) pairs.add(`${n % 3}`, `name ${n}`, `value ${n}`);
    expect(pairs.remaining).toBe(100);
    expect(pairs.take('1')).toEqual(
      Array.from({ length: 33 }, (_, n) => [`name ${3 * n + 1}`, `value ${3 * n + 1}`]),
    );
  });

  it('makes room when it was told to expect none', () => {
    const pairs = new SitePairs(0);
    pairs.add('1', 'Shade', 'Yes');
    expect(pairs.take('1')).toEqual([['Shade', 'Yes']]);
  });

  it('tells more than 65,536 pairs and texts apart', () => {
    const COUNT = 70_000;
    const pairs = new SitePairs(COUNT);
    pairs.add('long', 'first', 'pair');
    for (let n = 0; n < COUNT; n++) pairs.add(`${n}`, 'Site Length', `${n} ft`);
    pairs.add('long', 'last', 'pair');
    expect(pairs.take('65535')).toEqual([['Site Length', '65535 ft']]);
    expect(pairs.take('65536')).toEqual([['Site Length', '65536 ft']]);
    expect(pairs.take('69999')).toEqual([['Site Length', '69999 ft']]);
    expect(pairs.take('long')).toEqual([
      ['first', 'pair'],
      ['last', 'pair'],
    ]);
    expect(pairs.remaining).toBe(COUNT - 3);
  });
});

/**
 * @fileoverview Tests for HTML character references. Expected characters are
 * written as code points from the HTML 4 and Windows-1252 tables.
 * @module tests/services/directory/html-entities.test
 */

import { describe, expect, it } from 'vitest';
import { decodeEntities } from '@/services/directory/html-entities.js';

describe('decodeEntities', () => {
  it.each([
    ['&amp;', 0x26],
    ['&lt;', 0x3c],
    ['&quot;', 0x22],
    ['&apos;', 0x27],
    ['&nbsp;', 0xa0],
    ['&deg;', 0xb0],
    ['&frac12;', 0xbd],
    ['&Ntilde;', 0xd1],
    ['&ntilde;', 0xf1],
    ['&yuml;', 0xff],
    ['&rsquo;', 0x2019],
    ['&ndash;', 0x2013],
    ['&hellip;', 0x2026],
    ['&trade;', 0x2122],
    ['&Prime;', 0x2033],
  ])('reads the name %s', (reference, codePoint) => {
    expect(decodeEntities(`a${reference}b`)).toBe(`a${String.fromCodePoint(codePoint)}b`);
  });

  it.each([
    ['&#8217;', 0x2019],
    ['&#x2019;', 0x2019],
    ['&#X2019;', 0x2019],
    ['&#39;', 0x27],
    ['&#128512;', 0x1f600],
  ])('reads the number %s', (reference, codePoint) => {
    expect(decodeEntities(reference)).toBe(String.fromCodePoint(codePoint));
  });

  it.each([
    ['&#145;', 0x2018],
    ['&#146;', 0x2019],
    ['&#150;', 0x2013],
    ['&#x80;', 0x20ac],
  ])('reads %s as Windows-1252, as browsers do', (reference, codePoint) => {
    expect(decodeEntities(reference)).toBe(String.fromCodePoint(codePoint));
  });

  it.each([
    '&bogus;',
    '&AMP',
    '&nbsp',
    'Fish & Wildlife; open',
    '&#0;',
    '&#xD800;',
    '&#1114112;',
    '&constructor;',
    '&;',
  ])('leaves %j as written', (text) => {
    expect(decodeEntities(text)).toBe(text);
  });

  it('decodes once', () => {
    expect(decodeEntities('&amp;lt;b&amp;gt;')).toBe('&lt;b&gt;');
  });
});

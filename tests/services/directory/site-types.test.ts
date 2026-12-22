/**
 * @fileoverview Tests for the campsite type map: the export's 39 type strings,
 * each classified once.
 * @module tests/services/directory/site-types.test
 */

import { describe, expect, it } from 'vitest';
import {
  classifySiteType,
  isManagementType,
  namedPower,
  SITE_TYPE_MAP,
} from '@/services/directory/site-types.js';

/** The design's table, typed out: RIDB string, `site_type`, the further types it matches. */
const PUBLISHED = [
  ['STANDARD ELECTRIC', 'standard', []],
  ['STANDARD NONELECTRIC', 'standard', []],
  ['Designated Campsite', 'standard', []],
  ['TENT ONLY ELECTRIC', 'tent_only', []],
  ['TENT ONLY NONELECTRIC', 'tent_only', []],
  ['RV ELECTRIC', 'rv', []],
  ['RV NONELECTRIC', 'rv', []],
  ['GROUP STANDARD ELECTRIC', 'group', []],
  ['GROUP STANDARD NONELECTRIC', 'group', []],
  ['GROUP STANDARD AREA ELECTRIC', 'group', []],
  ['GROUP STANDARD AREA NONELECTRIC', 'group', []],
  ['GROUP TENT ONLY AREA NONELECTRIC', 'group', ['tent_only']],
  ['GROUP RV AREA NONELECTRIC', 'group', ['rv']],
  ['GROUP EQUESTRIAN', 'group', ['equestrian']],
  ['GROUP WALK TO', 'group', ['walk_in']],
  ['GROUP HIKE TO', 'group', ['walk_in']],
  ['EQUESTRIAN ELECTRIC', 'equestrian', []],
  ['EQUESTRIAN NONELECTRIC', 'equestrian', []],
  ['WALK TO', 'walk_in', []],
  ['HIKE TO', 'walk_in', []],
  ['BOAT IN', 'boat_in', []],
  ['CABIN ELECTRIC', 'cabin', []],
  ['CABIN NONELECTRIC', 'cabin', []],
  ['YURT', 'yurt', []],
  ['LOOKOUT', 'lookout', []],
  ['SHELTER ELECTRIC', 'shelter', []],
  ['SHELTER NONELECTRIC', 'shelter', []],
  ['OVERNIGHT SHELTER ELECTRIC', 'shelter', []],
  ['OVERNIGHT SHELTER NONELECTRIC', 'shelter', []],
  ['MOORING', 'mooring', []],
  ['ANCHORAGE', 'mooring', []],
  ['Zone', 'zone', []],
  ['PARKING', 'parking', []],
  ['GROUP SHELTER ELECTRIC', 'day_use', []],
  ['GROUP SHELTER NONELECTRIC', 'day_use', []],
  ['PICNIC', 'day_use', []],
  ['GROUP PICNIC AREA', 'day_use', []],
  ['BALL FIELD', 'day_use', []],
] as const;

describe('classifySiteType', () => {
  it.each(PUBLISHED)('classifies %s as %s', (raw, type, also) => {
    expect(classifySiteType(raw)).toEqual({ type, also, mapped: true });
  });

  it('holds each published string once and nothing else', () => {
    expect([...SITE_TYPE_MAP.keys()].sort()).toEqual(
      PUBLISHED.map(([raw]) => raw.toUpperCase()).sort(),
    );
  });

  it('folds case and spacing', () => {
    expect(classifySiteType(' standard  electric ')).toMatchObject({ type: 'standard' });
  });

  it.each(['TREEHOUSE', 'STANDARD', 'GROUP', ''])('stores the unknown %j as other', (raw) => {
    expect(classifySiteType(raw)).toEqual({ type: 'other', also: [], mapped: false });
  });
});

describe('isManagementType', () => {
  it('finds sites held back from the public, and only those', () => {
    expect(isManagementType('MANAGEMENT')).toBe(true);
    expect(isManagementType(' Management ')).toBe(true);
    expect(isManagementType('STANDARD ELECTRIC')).toBe(false);
    expect(isManagementType('MANAGEMENT ELECTRIC')).toBe(false);
  });
});

describe('namedPower', () => {
  it.each([
    ['STANDARD ELECTRIC', true],
    ['STANDARD NONELECTRIC', false],
    ['GROUP STANDARD AREA NONELECTRIC', false],
    ['cabin electric', true],
    ['BOAT IN', undefined],
    ['WALK TO', undefined],
  ])('reads %s as %s', (raw, power) => {
    expect(namedPower(raw)).toBe(power);
  });
});

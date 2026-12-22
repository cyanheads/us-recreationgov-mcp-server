/**
 * @fileoverview Tests for the fit rule on published campsites, by ID, from the
 * CSV rows through the real loader. The verdicts were worked out by hand from
 * the rows and "Fit rule" in `docs/design.md`.
 *
 * `fit-sites/` holds 25 more sites cut from the export of 2026-12-21: their
 * `Campsites` and `PermittedEquipment` rows, the attribute rows the rule reads,
 * and their facilities with only the ID, name, type, point, and flags filled in.
 * @module tests/services/query/fit-real-sites.test
 */

import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { openReadOnly } from '@/services/directory/read-only-handle.js';
import { readSiteColumns } from '@/services/directory/site-columns.js';
import type { SiteColumns } from '@/services/directory/types.js';
import { describeFit, evaluateFit, type Fit, fitOf, type Rig } from '@/services/query/fit.js';
import { buildFixtureDirectory, type FixtureTable } from '../../fixtures/export-fixture.js';
import { tempDir } from '../../fixtures/temp-dir.js';

/** Appends the rows of `fit-sites/` to a table of the fixture. */
const append = (table: FixtureTable) => (csv: string) => {
  const rows = readFileSync(new URL(`./fit-sites/${table}.csv`, import.meta.url), 'utf8');
  return csv + rows.slice(rows.indexOf('\n') + 1);
};

let columns: SiteColumns;
let indexById: Map<string, number>;
beforeAll(async () => {
  const { file } = await buildFixtureDirectory(tempDir(), {
    Campsites: append('Campsites'),
    CampsiteAttributes: append('CampsiteAttributes'),
    Facilities: append('Facilities'),
    PermittedEquipment: append('PermittedEquipment'),
  });
  const handle = await openReadOnly(file);
  columns = readSiteColumns(handle);
  const rowids = new Map(columns.rowid.entries().map(([index, rowid]) => [rowid, index]));
  indexById = new Map(
    handle
      .prepare<{ id: string; rowid: number }>('SELECT rowid, id FROM campsite')
      .all()
      .map(({ id, rowid }) => [id, rowids.get(rowid) as number]),
  );
  handle.close();
});

function judge(campsiteId: string, rig: Rig): { basis: string; fit: Fit } {
  const index = indexById.get(campsiteId);
  if (index === undefined) throw new Error(`The fixture has no campsite ${campsiteId}.`);
  return {
    fit: fitOf(evaluateFit(columns, index, rig)),
    basis: describeFit(columns, index, rig),
  };
}

/** `trailer 30`, or `trailer 30/50` with a combined length. */
function rigOf(text: string): Rig {
  const [type, lengths = ''] = text.split(' ');
  const [lengthFt, combinedFt] = lengths.split('/').map(Number);
  return {
    type,
    ...(lengths !== '' && { lengthFt }),
    ...(combinedFt !== undefined && { combinedFt }),
  } as Rig;
}

type Case = [campsiteId: string, rig: string, fit: Fit, basis: string];

describe('the design’s edge cases', () => {
  it.each<Case>([
    ['10207677', 'trailer 30', 'no', '26 ft limit for trailers'],
    ['10207677', 'trailer 24/48', 'no', '48 ft combination is longer than the site'],
    ['10207682', 'trailer 30', 'unknown', 'counts the trailer and tow vehicle together'],
    ['10207679', 'trailer 30', 'no', '20 ft maximum vehicle length'],
    ['10207673', 'trailer 30', 'unknown', 'publishes no length limit'],
    ['10158221', 'fifth_wheel 38', 'yes', '45 ft limit for fifth wheels'],
    ['10158221', 'fifth_wheel 38/50', 'yes', '50 ft maximum vehicle length'],
    ['10158221', 'fifth_wheel 38/60', 'unknown', '60 ft combination is longer than its 50 ft'],
    ['53617', 'fifth_wheel 38', 'yes', '42 ft limit for trailers'],
    ['28654', 'fifth_wheel 34/52', 'yes', '102 ft maximum vehicle length'],
    ['92675', 'trailer 28', 'unknown', 'lists RVs but not trailers'],
  ])('%s, %s: %s', (campsiteId, rig, fit, basis) => {
    expect(judge(campsiteId, rigOf(rig))).toEqual({ fit, basis: expect.stringContaining(basis) });
  });

  it('gives the design’s sentence for a lone maximum', () => {
    expect(judge('10207682', rigOf('trailer 30')).basis).toBe(
      'The only published limit is a 36 ft maximum vehicle length, which counts the trailer and tow vehicle together.',
    );
  });
});

describe('sites the design doesn’t mention', () => {
  it.each<Case>([
    // V 99 is a placeholder, D 20, S 125, every row without a length.
    ['34172', 'trailer 26', 'unknown', 'driveway is 20 ft long, shorter than the 26 ft trailer'],
    ['34172', 'motorhome 18', 'unknown', 'publishes no length limit; its driveway is 20 ft'],
    // V 25, D 34, RV 25, Trailer 20, a detailed list without FIFTH WHEEL and POP UP.
    ['10001494', 'fifth_wheel 20', 'unknown', 'lists trailers but not fifth wheels'],
    ['10001494', 'fifth_wheel 21', 'no', '20 ft limit for trailers'],
    ['10001494', 'popup 20', 'unknown', 'lists trailers but not pop-ups'],
    ['10001494', 'trailer 20', 'yes', '20 ft limit for trailers'],
    // V 20, D 37, a detailed list with RV 20 and no Trailer.
    ['10001561', 'trailer 15', 'no', "trailers aren't on the list"],
    ['10001561', 'motorhome 20', 'yes', '20 ft limit for motorhomes'],
    // D 33, no maximum, only Tent, VEHICLE 33, and CAR 33.
    ['10038905', 'van 33', 'unknown', 'lists vehicles but not camper vans'],
    ['10038905', 'van 34', 'no', '33 ft limit for vehicles'],
    ['10038905', 'motorhome 19', 'no', "motorhomes aren't on the list"],
    ['10038905', 'trailer 19', 'no', "trailers aren't on the list"],
    // V 20, D 20, RV 19, 0 vehicles.
    ['10154488', 'motorhome 19', 'unknown', 'allows 0 vehicles'],
    ['10154488', 'motorhome 20', 'no', '19 ft limit for motorhomes'],
    // TENT ONLY NONELECTRIC that lists RV 27 and Trailer 27.
    ['10124544', 'motorhome 20', 'no', 'for tents only'],
    ['10124544', 'tent', 'yes', 'lists tents'],
    // STANDARD, Site Access "Hike-In", V 35, Trailer 35.
    ['10050766', 'trailer 30', 'unknown', 'people hike, walk, boat, or bike in'],
    ['10050766', 'trailer 36', 'no', '35 ft maximum vehicle length'],
    // V 36, D 36, RV and Trailer without a length, SMALL TENT.
    ['10036869', 'trailer 11', 'yes', 'leaves at least 25 ft beyond the 11 ft trailer'],
    ['10036869', 'trailer 12', 'unknown', 'only published limit is a 36 ft maximum'],
    ['10036869', 'motorhome 36', 'yes', '36 ft maximum vehicle length'],
    ['10036869', 'tent', 'unknown', 'only small tents'],
    ['10036869', 'tent 12', 'yes', '12 ft tent counts as one'],
    ['10036869', 'tent 13', 'no', '13 ft tent is over 12 ft'],
    // D 30, V 40, Trailer 40: the driveway is shorter than the limit.
    ['100243', 'trailer 30', 'yes', '40 ft limit for trailers'],
    ['100243', 'trailer 32', 'unknown', 'driveway is 30 ft long, shorter than the 32 ft trailer'],
    ['100243', 'trailer 25/40', 'unknown', 'shorter than the 40 ft combination'],
    ['100243', 'trailer 25/41', 'unknown', 'driveway is 30 ft long'],
    // No D, S 12, Trailer 25.
    ['10047909', 'trailer 20', 'unknown', 'site is 12 ft long, shorter than the 20 ft trailer'],
    ['10047909', 'trailer 12', 'yes', '25 ft limit for trailers'],
    // V 20 below Trailer 30, S 30.
    ['10007498', 'trailer 20', 'yes', '30 ft limit for trailers'],
    ['10007498', 'trailer 25', 'no', '20 ft maximum vehicle length'],
    // V 23 is Trailer 10 plus 13, D 26.
    ['10101387', 'trailer 10/24', 'unknown', '24 ft combination is longer than its 23 ft'],
    ['10101387', 'trailer 10/23', 'yes', '23 ft maximum vehicle length'],
    // V 24 is Trailer 10 plus 14, D 26.
    ['10101388', 'trailer 10/25', 'no', '24 ft maximum vehicle length, which counts everything'],
    // D 31, no maximum, RV 22, Trailer 16, POP UP 16.
    ['10041358', 'trailer 16/31', 'yes', 'fits its 31 ft driveway'],
    ['10041358', 'trailer 16/32', 'unknown', 'shorter than the 32 ft combination'],
    ['10041358', 'motorhome 20/22', 'yes', '22 ft limit for motorhomes'],
    // V "70FT", D "70FT", RV and Trailer without a length.
    ['10035122', 'trailer 45', 'yes', '70 ft maximum vehicle length leaves at least 25 ft'],
    ['10035122', 'trailer 46', 'unknown', 'only published limit is a 70 ft maximum'],
    ['10035122', 'trailer 46/70', 'yes', '70 ft combination is within'],
    // A cabin that lists RV and Trailer.
    ['10116525', 'motorhome 20', 'no', 'is a cabin'],
    ['10116525', 'tent', 'no', 'is a cabin'],
    // V 30, D 30, a coarse list with RV 30 and no Trailer.
    ['10040570', 'trailer 28', 'unknown', 'lists RVs but not trailers'],
    ['10040570', 'popup 28', 'unknown', 'lists RVs but not pop-ups'],
    ['10040570', 'van 30', 'yes', '30 ft limit for RVs'],
    // D 56, no maximum, FIFTH WHEEL without a length beside Trailer 50.
    ['10004083', 'fifth_wheel 50', 'yes', '50 ft limit for trailers'],
    ['10004083', 'fifth_wheel 51', 'no', '50 ft limit for trailers'],
    ['10004083', 'fifth_wheel 40/56', 'yes', 'fits its 56 ft driveway'],
    ['10004083', 'fifth_wheel 40/57', 'unknown', 'shorter than the 57 ft combination'],
    // A zone with no attributes and no list.
    ['619829', 'trailer 20', 'unknown', 'publishes no list'],
    ['619829', 'tent', 'unknown', 'publishes no list'],
    // PARKING, V 22, D 22, VEHICLE and CAR without a length.
    ['10378777', 'van 22', 'unknown', 'lists vehicles but not camper vans'],
    ['10378777', 'van 23', 'no', '22 ft maximum vehicle length'],
    // GROUP WALK TO, Tent only.
    ['10190877', 'trailer 10', 'no', 'People walk in'],
    ['10190877', 'tent', 'yes', 'lists tents'],
    // EQUESTRIAN, V 45, D 45, every row 45.
    ['10011397', 'trailer 45', 'yes', '45 ft limit for trailers'],
    ['10011397', 'trailer 30/46', 'unknown', 'driveway is 45 ft long'],
    // OVERNIGHT SHELTER, V 69, no D, S 45, Trailer 69.
    ['55095', 'trailer 45', 'yes', '69 ft limit for trailers'],
    ['55095', 'trailer 46', 'unknown', 'site is 45 ft long'],
    // FIFTH WHEEL "99" reads as listed without a length, so Trailer 35 applies.
    ['10120232', 'fifth_wheel 35', 'yes', '35 ft limit for trailers'],
    // D "55'x22'", V 48, Trailer 48.
    ['89307', 'trailer 30/48', 'yes', '48 ft maximum vehicle length'],
    ['89307', 'trailer 30/49', 'unknown', '49 ft combination is longer than its 48 ft'],
    // Look Rock 23: every row 16 ft, no V, D, or S.
    ['10207659', 'trailer 16', 'yes', '16 ft limit for trailers'],
    ['10207659', 'trailer 16/30', 'unknown', 'nothing published shows that the 30 ft combination'],
    // Upper Pines 192: RV NONELECTRIC, V 27, no Tent, SMALL TENT, no FIFTH WHEEL, Trailer 18.
    ['116', 'fifth_wheel 18', 'unknown', 'lists trailers but not fifth wheels'],
    ['116', 'tent 10', 'yes', 'only small tents'],
  ])('%s, %s: %s', (campsiteId, rig, fit, basis) => {
    expect(judge(campsiteId, rigOf(rig))).toEqual({ fit, basis: expect.stringContaining(basis) });
  });
});

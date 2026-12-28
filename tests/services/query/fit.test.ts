/**
 * @fileoverview Tests for the fit rule over made-up sites: each numbered step of
 * "Fit rule" in `docs/design.md` on its own, limits equal to the rig and a foot
 * either side, and the order of the steps. Published sites are in
 * `fit-real-sites.test.ts`, and the properties that must hold for any site in
 * `tests/fuzz/fit.fuzz.test.ts`.
 * @module tests/services/query/fit.test
 */

import { describe, expect, it } from 'vitest';
import {
  describeFit,
  equipmentFor,
  evaluateFit,
  type Fit,
  fitOf,
  isTowed,
  RIG_TYPES,
  type Rig,
  statedLimitFt,
  type VehicleRig,
} from '@/services/query/fit.js';
import { type SiteSpec, siteColumns } from './site-columns.js';

/** The verdict and its sentence, as a result carries them. */
function judge(site: SiteSpec, rig: Rig): { basis: string; fit: Fit } {
  const columns = siteColumns([site]);
  return { fit: fitOf(evaluateFit(columns, 0, rig)), basis: describeFit(columns, 0, rig) };
}
const verdict = (site: SiteSpec, rig: Rig) => judge(site, rig).fit;

const trailer = (lengthFt: number, combinedFt?: number): Rig => ({
  type: 'trailer',
  lengthFt,
  ...(combinedFt !== undefined && { combinedFt }),
});
const fifthWheel = (lengthFt: number): Rig => ({ type: 'fifth_wheel', lengthFt });
const popup = (lengthFt: number): Rig => ({ type: 'popup', lengthFt });
const motorhome = (lengthFt: number, combinedFt?: number): Rig => ({
  type: 'motorhome',
  lengthFt,
  ...(combinedFt !== undefined && { combinedFt }),
});
const van = (lengthFt: number): Rig => ({ type: 'van', lengthFt });
const truckCamper = (lengthFt: number): Rig => ({ type: 'truck_camper', lengthFt });

/** Admits a 30 ft trailer by its own row, with room to spare everywhere else. */
const ROOMY: SiteSpec = {
  maximum: 60,
  driveway: 60,
  vehicles: 2,
  list: { Tent: null, RV: 40, Trailer: 40 },
};

describe('each step on its own', () => {
  it('starts from a site every step lets through', () => {
    expect(judge(ROOMY, trailer(30))).toEqual({
      fit: 'yes',
      basis: "The 30 ft trailer is within the site's 40 ft limit for trailers.",
    });
  });

  it.each<[step: string, change: SiteSpec, rig: Rig, fit: Fit, basis: string]>([
    ['1', { type: 'TENT ONLY NONELECTRIC' }, trailer(30), 'no', 'The site is for tents only.'],
    [
      '2',
      { maximum: 29 },
      trailer(30),
      'no',
      "The 30 ft trailer is longer than the site's 29 ft maximum vehicle length.",
    ],
    [
      '4',
      { list: { Tent: null, VEHICLE: null } },
      trailer(30),
      'no',
      "The site lists the equipment it allows, and trailers aren't on the list.",
    ],
    [
      '5',
      { list: { Trailer: 29 } },
      trailer(30),
      'no',
      "The 30 ft trailer is longer than the site's 29 ft limit for trailers.",
    ],
    [
      '6',
      {},
      trailer(30, 61),
      'no',
      "The 61 ft combination is longer than the site's 60 ft maximum vehicle length, which counts everything hitched.",
    ],
    [
      '7',
      { list: { Tent: null, RV: 40 } },
      trailer(30),
      'unknown',
      "The site lists RVs but not trailers, so it doesn't say whether one is allowed.",
    ],
    [
      '8, on foot',
      { walkIn: true },
      trailer(30),
      'unknown',
      'The site says people hike, walk, boat, or bike in, and not that they drive in.',
    ],
    ['8, no vehicles', { vehicles: 0 }, trailer(30), 'unknown', 'The site allows 0 vehicles.'],
    [
      '9',
      { driveway: 29 },
      trailer(30),
      'unknown',
      'The driveway is 29 ft long, shorter than the 30 ft trailer, though no published limit rules it out.',
    ],
    [
      '9, hitched, over a maximum that may be the trailer’s own',
      { driveway: 38, maximum: 38, list: { Trailer: 38 } },
      trailer(30, 50),
      'unknown',
      "The driveway is 38 ft long, shorter than the 50 ft combination, and the site's 38 ft maximum vehicle length is too, though that may be for the trailer alone.",
    ],
  ])('step %s changes the answer', (_step, change, rig, fit, basis) => {
    expect(judge({ ...ROOMY, ...change }, rig)).toEqual({ fit, basis });
  });

  it('step 3: a site without an equipment list is unknown however long it is', () => {
    const { list: _, ...unlisted } = ROOMY;
    expect(judge(unlisted, trailer(30))).toEqual({
      fit: 'unknown',
      basis: 'The site publishes no list of allowed equipment.',
    });
  });

  it('step 10: a long driveway alone is never a yes, and the basis reports it', () => {
    const site: SiteSpec = { driveway: 100, list: { RV: null, Trailer: null } };
    for (const rig of [trailer(30), motorhome(30), trailer(30, 50)]) {
      expect(judge(site, rig)).toEqual({
        fit: 'unknown',
        basis:
          'The site publishes no length limit; its driveway is 100 ft long, which alone is no promise.',
      });
    }
    expect(judge({ list: { Trailer: null } }, trailer(30)).basis).toBe(
      'The site publishes no length limit.',
    );
  });

  it('step 11: a combination within the maximum is a yes', () => {
    expect(judge(ROOMY, trailer(30, 60))).toEqual({
      fit: 'yes',
      basis: "The 60 ft combination is within the site's 60 ft maximum vehicle length.",
    });
  });

  it('step 11: without a maximum, the rig’s own limit or the driveway can admit the combination', () => {
    const site: SiteSpec = { list: { Trailer: 40 } };
    expect(judge(site, trailer(30, 40))).toEqual({
      fit: 'yes',
      basis: "The 40 ft combination is within the site's 40 ft limit for trailers.",
    });
    expect(judge({ ...site, driveway: 50 }, trailer(30, 50))).toEqual({
      fit: 'yes',
      basis:
        "The 30 ft trailer is within the site's 40 ft limit for trailers, and the 50 ft combination fits its 50 ft driveway.",
    });
    expect(judge(site, trailer(30, 41))).toEqual({
      fit: 'unknown',
      basis:
        "The 30 ft trailer is within the site's 40 ft limit for trailers, but nothing published shows that the 41 ft combination fits.",
    });
    // Site Length isn't the driveway: it can show that a rig is too long, never that it fits.
    expect(verdict({ ...site, siteLength: 60 }, trailer(30, 50))).toBe('unknown');
  });

  it('step 12: a lone maximum has to leave a towed rig 25 ft', () => {
    const site: SiteSpec = { maximum: 55, list: { RV: null, Trailer: null } };
    expect(judge(site, trailer(30))).toEqual({
      fit: 'yes',
      basis:
        "The site's 55 ft maximum vehicle length leaves at least 25 ft beyond the 30 ft trailer for a tow vehicle and hitch.",
    });
    expect(judge(site, trailer(31))).toEqual({
      fit: 'unknown',
      basis:
        'The only published limit is a 55 ft maximum vehicle length, which counts the trailer and tow vehicle together.',
    });
    expect(verdict(site, fifthWheel(30))).toBe('yes');
    expect(verdict(site, fifthWheel(31))).toBe('unknown');
    expect(verdict(site, popup(30))).toBe('yes');
    expect(verdict(site, popup(31))).toBe('unknown');
  });

  it('step 13: a lone maximum is enough for a rig that drives itself', () => {
    const site: SiteSpec = { maximum: 31, list: { RV: null, Trailer: null } };
    expect(judge(site, motorhome(31))).toEqual({
      fit: 'yes',
      basis: "The 31 ft motorhome is within the site's 31 ft maximum vehicle length.",
    });
  });
});

describe('a limit equal to the rig, and a foot either side', () => {
  it.each<[limit: string, site: SiteSpec, at: Rig, over: Rig, beyond: Fit]>([
    ['the maximum', { maximum: 35, list: { RV: null } }, motorhome(35), motorhome(36), 'no'],
    ['the rig’s own limit', { list: { Trailer: 35 } }, trailer(35), trailer(36), 'no'],
    ['the driveway', { driveway: 35, list: { Trailer: 50 } }, trailer(35), trailer(36), 'unknown'],
    [
      'the site length without a driveway',
      { siteLength: 35, list: { Trailer: 50 } },
      trailer(35),
      trailer(36),
      'unknown',
    ],
    [
      'the maximum, hitched',
      { maximum: 50, list: { Trailer: 30 } },
      trailer(30, 50),
      trailer(30, 51),
      'no',
    ],
    [
      'the driveway, hitched',
      { driveway: 50, list: { Trailer: 30 } },
      trailer(30, 50),
      trailer(30, 51),
      'unknown',
    ],
  ])('%s', (_limit, site, at, over, beyond) => {
    const under = { ...at, lengthFt: (at.lengthFt as number) - 1 } as Rig;
    expect([verdict(site, under), verdict(site, at), verdict(site, over)]).toEqual([
      'yes',
      'yes',
      beyond,
    ]);
  });

  it('reads a maximum 14 ft over the rig’s own limit as the whole combination, 13 ft not', () => {
    const over = (maximum: number) => judge({ maximum, list: { Trailer: 26 } }, trailer(26, 41));
    expect(over(40)).toEqual({
      fit: 'no',
      basis:
        "The 41 ft combination is longer than the site's 40 ft maximum vehicle length, which counts everything hitched.",
    });
    expect(over(39)).toEqual({
      fit: 'unknown',
      basis:
        "The 26 ft trailer is within the site's 26 ft limit for trailers, but the 41 ft combination is longer than its 39 ft maximum vehicle length.",
    });
  });
});

describe('the order of the steps', () => {
  it.each<[order: string, site: SiteSpec, rig: Rig, fit: Fit]>([
    ['1 before 3: tents only, no list', { type: 'TENT ONLY NONELECTRIC' }, trailer(30), 'no'],
    ['2 before 3: over the maximum, no list', { maximum: 29 }, trailer(30), 'no'],
    ['3 before 9: no list, short driveway', { driveway: 10 }, trailer(30), 'unknown'],
    [
      '4 before 8: not listed, on foot',
      { walkIn: true, list: { Tent: null } },
      motorhome(20),
      'no',
    ],
    ['5 before 7: over the only related row', { list: { RV: 29 } }, trailer(30), 'no'],
    [
      '5 before 8: over its limit, on foot',
      { walkIn: true, list: { Trailer: 29 } },
      trailer(30),
      'no',
    ],
    [
      '6 before 7: hitched over, RV row only',
      { maximum: 40, list: { RV: null } },
      trailer(30, 41),
      'no',
    ],
    [
      '6 before 8: hitched over, no vehicles',
      { maximum: 40, vehicles: 0, list: { Trailer: null } },
      trailer(30, 41),
      'no',
    ],
    [
      '6 before 9: hitched over, short driveway',
      { maximum: 40, driveway: 35, list: { Trailer: 26 } },
      trailer(26, 41),
      'no',
    ],
    [
      '8 before 13: within every limit, on foot',
      { ...ROOMY, walkIn: true },
      trailer(30),
      'unknown',
    ],
    [
      '9 before 11: hitched within the maximum, short driveway',
      { maximum: 60, driveway: 49, list: { Trailer: 40 } },
      trailer(30, 50),
      'unknown',
    ],
    [
      '9 before 12: 25 ft to spare, short driveway',
      { maximum: 60, driveway: 29, list: { Trailer: null } },
      trailer(30),
      'unknown',
    ],
    [
      '10 before 11: hitched within the driveway, no limit',
      { driveway: 60, list: { Trailer: null } },
      trailer(30, 50),
      'unknown',
    ],
    [
      '11 before 12: hitched within a maximum that leaves under 25 ft',
      { maximum: 50, list: { Trailer: null } },
      trailer(30, 50),
      'yes',
    ],
  ])('%s', (_order, site, rig, fit) => {
    expect(verdict(site, rig)).toBe(fit);
  });

  it('names the related row before the access and the driveway, which leave it unknown too', () => {
    const site: SiteSpec = { walkIn: true, driveway: 20, list: { RV: null } };
    expect(judge(site, trailer(30)).basis).toContain('lists RVs but not trailers');
    expect(judge({ ...site, list: { Trailer: 40 } }, trailer(30)).basis).toContain('people hike');
  });
});

describe('the equipment row that speaks for a rig', () => {
  const DETAILED = { Tent: null, 'PICKUP CAMPER': null, 'CARAVAN/CAMPER VAN': null } as const;

  it.each<[rig: Rig, own: SiteSpec['list']]>([
    [motorhome(30), { RV: 30 }],
    [motorhome(30), { 'RV/MOTORHOME': 30 }],
    [trailer(30), { Trailer: 30 }],
    [fifthWheel(30), { 'FIFTH WHEEL': 30, Trailer: 20 }],
    [popup(30), { 'POP UP': 30, Trailer: 20 }],
    [truckCamper(30), { 'PICKUP CAMPER': 30, RV: 20 }],
    [van(30), { 'CARAVAN/CAMPER VAN': 30, RV: 20 }],
  ])('%o reads its own row first', (rig, list) => {
    expect(verdict({ list }, rig)).toBe('yes');
    expect(verdict({ list }, { ...rig, lengthFt: 31 } as Rig)).toBe('no');
  });

  it.each<[rig: Rig, list: SiteSpec['list'], rows: string]>([
    [fifthWheel(30), { Trailer: 30 }, 'trailers'],
    [popup(30), { Trailer: 30 }, 'trailers'],
    [truckCamper(30), { RV: 30 }, 'RVs'],
    [van(30), { 'RV/MOTORHOME': 30 }, 'RVs'],
  ])('%o falls back to the coarse row on a coarse list', (rig, list, rows) => {
    expect(judge({ list }, rig)).toMatchObject({
      fit: 'yes',
      basis: expect.stringContaining(`30 ft limit for ${rows}.`),
    });
    expect(verdict({ list }, { ...rig, lengthFt: 31 } as Rig)).toBe('no');
  });

  it.each<[rig: Rig, list: SiteSpec['list'], basis: string]>([
    [fifthWheel(30), { ...DETAILED, Trailer: 30 }, 'lists trailers but not fifth wheels'],
    [popup(30), { ...DETAILED, Trailer: 30 }, 'lists trailers but not pop-ups'],
    [truckCamper(30), { 'POP UP': null, RV: 30 }, 'lists RVs but not truck campers'],
    [van(30), { 'POP UP': null, 'RV/MOTORHOME': 30 }, 'lists RVs but not camper vans'],
  ])(
    '%o is unsettled by the coarse row on a detailed list, up to that row’s limit',
    (rig, list, basis) => {
      expect(judge({ list }, rig)).toEqual({
        fit: 'unknown',
        basis: expect.stringContaining(basis),
      });
      expect(judge({ list }, { ...rig, lengthFt: 31 } as Rig)).toEqual({
        fit: 'no',
        basis: expect.stringContaining("longer than the site's 30 ft limit"),
      });
    },
  );

  it('takes the coarse row’s length when its own row states none', () => {
    const list = { 'FIFTH WHEEL': null, Trailer: 32 };
    expect(judge({ list }, fifthWheel(32))).toEqual({
      fit: 'yes',
      basis: "The 32 ft fifth wheel is within the site's 32 ft limit for trailers.",
    });
    expect(verdict({ list }, fifthWheel(33))).toBe('no');
    // Neither states one, so the row settles nothing by itself.
    expect(verdict({ list: { 'FIFTH WHEEL': null, Trailer: null } }, fifthWheel(20))).toBe(
      'unknown',
    );
  });

  it('reads an RV row without a trailer row as open on a coarse list and as a no on a detailed one', () => {
    for (const rig of [trailer(20), fifthWheel(20), popup(20)]) {
      expect(verdict({ list: { Tent: null, RV: 40 } }, rig)).toBe('unknown');
      expect(verdict({ list: { Tent: null, 'RV/MOTORHOME': null } }, rig)).toBe('unknown');
      expect(verdict({ list: { ...DETAILED, RV: 40 } }, rig)).toBe('no');
      expect(verdict({ list: { Tent: null, CAR: 40, VEHICLE: 40 } }, rig)).toBe('no');
    }
  });

  it('leaves a van and a truck camper open where only vehicles are listed, up to the longer limit', () => {
    for (const rig of [van, truckCamper]) {
      const list = { Tent: null, VEHICLE: 18, CAR: 20 };
      expect(judge({ list }, rig(20))).toEqual({
        fit: 'unknown',
        basis: expect.stringContaining('The site lists vehicles but not '),
      });
      expect(verdict({ list }, rig(21))).toBe('no');
      expect(verdict({ list: { VEHICLE: 18 } }, rig(18))).toBe('unknown');
      expect(verdict({ list: { VEHICLE: 18 } }, rig(19))).toBe('no');
      // A listed row without a length leaves the pair without one.
      expect(verdict({ list: { VEHICLE: 18, CAR: null } }, rig(60))).toBe('unknown');
      expect(verdict({ list: { Tent: null, Boat: null } }, rig(18))).toBe('no');
    }
  });

  it('gives a motorhome no substitute row', () => {
    expect(verdict({ list: { Trailer: 60, VEHICLE: 60, CAR: 60 } }, motorhome(20))).toBe('no');
    expect(
      verdict({ list: { 'CARAVAN/CAMPER VAN': 60, 'PICKUP CAMPER': 60 } }, motorhome(20)),
    ).toBe('no');
  });

  it('reports the limit that applies, or none', () => {
    const limitOf = (list: SiteSpec['list'], type: 'fifth_wheel' | 'trailer') =>
      equipmentFor(siteColumns([{ list }]), 0, type).limitFt;
    expect(limitOf({ Trailer: 32, 'FIFTH WHEEL': null }, 'fifth_wheel')).toBe(32);
    expect(limitOf({ Trailer: null }, 'trailer')).toBeNaN();
    expect(limitOf({ Tent: 40 }, 'trailer')).toBeNaN();
  });

  it.each<[type: VehicleRig['type'], list: SiteSpec['list'], limit: number]>([
    ['motorhome', { RV: 30, Trailer: 40, VEHICLE: 50 }, 30],
    ['trailer', { RV: 30, Trailer: 40, VEHICLE: 50 }, 40],
    ['fifth_wheel', { 'FIFTH WHEEL': 20, Trailer: 40 }, 20],
    ['fifth_wheel', { RV: 30, Trailer: 40 }, 40],
    ['popup', { RV: 30, Trailer: 40 }, 40],
    ['truck_camper', { RV: 30, VEHICLE: 50 }, 30],
    ['van', { 'RV/MOTORHOME': 30, CAR: 50 }, 30],
    // A listed row without a length takes that of the plain one.
    ['fifth_wheel', { 'FIFTH WHEEL': null, Trailer: 40 }, 40],
    // Rows of other equipment alone.
    ['trailer', { RV: 30 }, Number.NaN],
    ['fifth_wheel', { 'RV/MOTORHOME': 30 }, Number.NaN],
    ['popup', { RV: 30, VEHICLE: 50 }, Number.NaN],
    ['truck_camper', { VEHICLE: 50 }, Number.NaN],
    ['van', { VEHICLE: 50, CAR: 45 }, Number.NaN],
    ['motorhome', { Trailer: 40, VEHICLE: 50 }, Number.NaN],
    // Detailed lists that leave the rig out.
    ['fifth_wheel', { 'POP UP': 20, Trailer: 40 }, Number.NaN],
    ['popup', { 'FIFTH WHEEL': 20, Trailer: 40 }, Number.NaN],
    ['truck_camper', { 'POP UP': 20, RV: 30, VEHICLE: 50 }, Number.NaN],
    ['van', { 'POP UP': 20, RV: 30, CAR: 50 }, Number.NaN],
    // A row for the rig that states no length, and no list at all.
    ['trailer', { RV: 30, Trailer: null }, Number.NaN],
    ['van', undefined, Number.NaN],
  ])('states for a %s, of %j, only a limit of its own or of a coarse list', (type, list, limit) => {
    expect(statedLimitFt(siteColumns([{ list }]), 0, type)).toBe(limit);
  });
});

describe('the type of a site', () => {
  const list = { Tent: null, RV: 60, Trailer: 60 };

  it.each([
    'TENT ONLY ELECTRIC',
    'TENT ONLY NONELECTRIC',
    'GROUP TENT ONLY AREA NONELECTRIC',
    'WALK TO',
    'HIKE TO',
    'GROUP WALK TO',
    'GROUP HIKE TO',
    'BOAT IN',
    'MOORING',
    'ANCHORAGE',
    'CABIN ELECTRIC',
    'CABIN NONELECTRIC',
    'YURT',
    'LOOKOUT',
  ])('%s takes no rig, whatever it lists', (type) => {
    for (const rig of [trailer(10), motorhome(10), van(10)]) {
      expect(verdict({ type, maximum: 60, list }, rig)).toBe('no');
    }
  });

  it.each([
    'STANDARD ELECTRIC',
    'Designated Campsite',
    'RV NONELECTRIC',
    'GROUP STANDARD NONELECTRIC',
    'GROUP RV AREA NONELECTRIC',
    'GROUP EQUESTRIAN',
    'EQUESTRIAN NONELECTRIC',
    'OVERNIGHT SHELTER ELECTRIC',
    'SHELTER NONELECTRIC',
    'PARKING',
    'Zone',
  ])('%s goes by its equipment list', (type) => {
    expect(verdict({ type, list }, trailer(30))).toBe('yes');
    expect(verdict({ type, list }, trailer(61))).toBe('no');
    expect(verdict({ type, list: { Tent: null } }, trailer(30))).toBe('no');
  });

  it('is named in the basis', () => {
    const basisOf = (type: string) => judge({ type }, trailer(20)).basis;
    expect(basisOf('CABIN ELECTRIC')).toContain('is a cabin');
    expect(basisOf('YURT')).toContain('is a yurt');
    expect(basisOf('LOOKOUT')).toContain('is a lookout');
    expect(basisOf('BOAT IN')).toContain('reached by boat');
    expect(basisOf('ANCHORAGE')).toContain('mooring for a boat');
    expect(basisOf('HIKE TO')).toContain('People walk in');
    // A group site is excluded by what else it is.
    expect(basisOf('GROUP WALK TO')).toContain('People walk in');
    expect(basisOf('GROUP TENT ONLY AREA NONELECTRIC')).toContain('for tents only');
  });
});

describe('a tent', () => {
  const tent = (lengthFt?: number): Rig => ({
    type: 'tent',
    ...(lengthFt !== undefined && { lengthFt }),
  });

  it.each(['CABIN ELECTRIC', 'YURT', 'LOOKOUT', 'MOORING', 'ANCHORAGE'])(
    'is not for a %s that lists one',
    (type) => {
      expect(verdict({ type, list: { Tent: null } }, tent())).toBe('no');
    },
  );

  it.each(['WALK TO', 'HIKE TO', 'BOAT IN', 'GROUP WALK TO', 'STANDARD ELECTRIC', 'Zone'])(
    'goes by the list at a %s',
    (type) => {
      expect(judge({ type, list: { Tent: null } }, tent())).toEqual({
        fit: 'yes',
        basis: 'The site lists tents.',
      });
      expect(verdict({ type, list: { RV: 40 } }, tent())).toBe('no');
      expect(verdict({ type }, tent())).toBe('unknown');
    },
  );

  it('needs no list where the type says tents', () => {
    expect(judge({ type: 'TENT ONLY NONELECTRIC' }, tent())).toEqual({
      fit: 'yes',
      basis: 'The site is for tents only.',
    });
    expect(verdict({ type: 'GROUP TENT ONLY AREA NONELECTRIC' }, tent())).toBe('yes');
  });

  it('ignores a tent row’s length and every vehicle limit', () => {
    const site: SiteSpec = { maximum: 10, driveway: 5, vehicles: 0, walkIn: true };
    expect(verdict({ ...site, list: { Tent: 8 } }, tent(20))).toBe('yes');
    expect(verdict({ ...site, list: { 'LARGE TENT OVER 9X12`': 8 } }, tent(20))).toBe('yes');
  });

  it.each([
    [6, 10],
    [10, 6],
  ])('checks both sides of a %i × %i ft pad', (tentPadLength, tentPadWidth) => {
    const pad = { tentPadLength, tentPadWidth };
    const small = { ...pad, list: { 'SMALL TENT': null } };
    expect(verdict(small, tent(10))).toBe('yes');
    expect(verdict(small, tent(12))).toBe('unknown');
    expect(verdict(small, tent(13))).toBe('no');
    expect(verdict({ ...pad, type: 'TENT ONLY NONELECTRIC' }, tent(10.1))).toBe('unknown');
    expect(verdict({ ...pad, ...ROOMY }, tent())).toBe('yes');
    expect(verdict({ ...pad, ...ROOMY }, trailer(30))).toBe('yes');
    expect(verdict({ ...pad, list: { RV: 40 } }, tent(20))).toBe('no');
    expect(judge(pad, tent(20)).basis).toBe('The site publishes no list of allowed equipment.');
  });

  it('leaves permission alone when only one side is stated', () => {
    expect(verdict({ ...ROOMY, tentPadLength: 10 }, tent(18))).toBe('yes');
    expect(verdict({ ...ROOMY, tentPadWidth: 10 }, tent(18))).toBe('yes');
  });

  it('enforces the size limit where small tents alone are listed', () => {
    const list = { RV: 40, 'SMALL TENT': null };
    expect(judge({ list }, tent())).toEqual({
      fit: 'unknown',
      basis: 'The site lists only small tents, up to about 12 ft.',
    });
    expect(judge({ list }, tent(12))).toEqual({
      fit: 'yes',
      basis: 'The site lists only small tents, and a 12 ft tent counts as one.',
    });
    expect(judge({ list }, tent(13))).toEqual({
      fit: 'no',
      basis: 'The site lists only small tents, and a 13 ft tent is over 12 ft.',
    });
    expect(judge({ list }, tent(8)).basis).toContain('and an 8 ft tent counts as one.');
    expect(judge({ list }, tent(18)).basis).toContain('and an 18 ft tent is over 12 ft.');
    expect(verdict({ list: { ...list, 'LARGE TENT OVER 9X12`': null } }, tent(30))).toBe('yes');
  });
});

describe('isTowed', () => {
  it('is true for what another vehicle pulls', () => {
    const towed = RIG_TYPES.filter((type) => isTowed({ type, lengthFt: 20 } as Rig));
    expect(towed.sort()).toEqual(['fifth_wheel', 'popup', 'trailer']);
  });
});

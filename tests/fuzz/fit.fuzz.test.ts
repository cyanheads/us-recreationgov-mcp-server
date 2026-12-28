/**
 * @fileoverview Properties of the fit rule that must hold at any site: a longer
 * rig never fits better, a higher limit never takes a yes back, and a yes never
 * goes past a number the site states. Lengths come from a narrow range, so equal
 * ones and near misses are common.
 * @module tests/fuzz/fit.fuzz.test
 */

import * as fc from 'fast-check';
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
  type VehicleRig,
} from '@/services/query/fit.js';
import { type EquipmentName, type SiteSpec, siteColumns } from '../services/query/site-columns.js';

const RUNS = { numRuns: 3_000, seed: 20_261_222 };

/** The rows some rig reads, and one none does. */
const ROWS: EquipmentName[] = [
  'Tent',
  'SMALL TENT',
  'RV',
  'RV/MOTORHOME',
  'Trailer',
  'FIFTH WHEEL',
  'PICKUP CAMPER',
  'POP UP',
  'CARAVAN/CAMPER VAN',
  'VEHICLE',
  'CAR',
  'Boat',
];
const TYPES = [
  'GROUP STANDARD NONELECTRIC',
  'EQUESTRIAN NONELECTRIC',
  'TENT ONLY NONELECTRIC',
  'CABIN ELECTRIC',
  'WALK TO',
];

const limit = fc.integer({ min: 15, max: 70 });

const siteArbitrary: fc.Arbitrary<SiteSpec> = fc.record(
  {
    type: fc.oneof(
      { weight: 4, arbitrary: fc.constant('STANDARD NONELECTRIC') },
      { weight: 1, arbitrary: fc.constantFrom(...TYPES) },
    ),
    maximum: limit,
    driveway: limit,
    siteLength: limit,
    tentPadLength: fc.integer({ min: 6, max: 20 }),
    tentPadWidth: fc.integer({ min: 6, max: 20 }),
    vehicles: fc.integer({ min: 0, max: 5 }),
    walkIn: fc.constantFrom(false, false, false, true),
    // The loader never stores a list without rows, so neither does this.
    list: fc.dictionary(fc.constantFrom(...ROWS), fc.option(limit, { nil: null }), {
      minKeys: 1,
      maxKeys: 8,
    }),
  },
  { requiredKeys: ['type'] },
);

const vehicleArbitrary: fc.Arbitrary<VehicleRig> = fc
  .record({
    type: fc.constantFrom(...RIG_TYPES.filter((type) => type !== 'tent')),
    lengthFt: fc.integer({ min: 8, max: 45 }),
    extraFt: fc.option(fc.integer({ min: 0, max: 30 }), { nil: undefined }),
  })
  .map(({ type, lengthFt, extraFt }) => ({
    type,
    lengthFt,
    ...(extraFt !== undefined && { combinedFt: lengthFt + extraFt }),
  }));

const rigArbitrary: fc.Arbitrary<Rig> = fc.oneof(
  { weight: 9, arbitrary: vehicleArbitrary },
  {
    weight: 1,
    arbitrary: fc.record({
      type: fc.constant('tent' as const),
      lengthFt: fc.integer({ min: 8, max: 20 }),
    }),
  },
);
const more = fc.integer({ min: 1, max: 30 });

const verdict = (site: SiteSpec, rig: Rig): Fit => fitOf(evaluateFit(siteColumns([site]), 0, rig));
const RANK: Record<Fit, number> = { no: 0, unknown: 1, yes: 2 };

/** A site with one of its stated limits raised, or as it was when it doesn't state that one. */
function raise(
  site: SiteSpec,
  which: 'driveway' | 'list' | 'maximum' | 'siteLength',
  feet: number,
): SiteSpec {
  if (which !== 'list') {
    const stated = site[which];
    return stated === undefined ? site : { ...site, [which]: stated + feet };
  }
  if (!site.list) return site;
  const rows = Object.entries(site.list).map(([name, max]) => [
    name,
    max === null ? max : max + feet,
  ]);
  return { ...site, list: Object.fromEntries(rows) };
}

describe('the fit rule', () => {
  it('never judges a longer rig better', async () => {
    await fc.assert(
      fc.property(siteArbitrary, rigArbitrary, more, (site, rig, feet) => {
        const longer = {
          ...rig,
          lengthFt: (rig.lengthFt as number) + feet,
          // The whole grows with the rig.
          ...('combinedFt' in rig && { combinedFt: (rig.combinedFt as number) + feet }),
        } as Rig;
        expect(RANK[verdict(site, longer)]).toBeLessThanOrEqual(RANK[verdict(site, rig)]);
      }),
      RUNS,
    );
  });

  it('never judges a longer combination better', async () => {
    await fc.assert(
      fc.property(siteArbitrary, vehicleArbitrary, more, (site, rig, feet) => {
        const combinedFt = rig.combinedFt ?? rig.lengthFt;
        const shorter = verdict(site, { ...rig, combinedFt });
        const longer = verdict(site, { ...rig, combinedFt: combinedFt + feet });
        expect(RANK[longer]).toBeLessThanOrEqual(RANK[shorter]);
      }),
      RUNS,
    );
  });

  it('never takes a yes back when a stated limit is raised', async () => {
    let confirmed = 0;
    await fc.assert(
      fc.property(
        siteArbitrary,
        rigArbitrary,
        fc.constantFrom('maximum', 'driveway', 'siteLength', 'list'),
        more,
        (site, rig, which, feet) => {
          if (verdict(site, rig) !== 'yes') return;
          confirmed++;
          expect(verdict(raise(site, which, feet), rig)).toBe('yes');
        },
      ),
      RUNS,
    );
    expect(confirmed).toBeGreaterThan(300);
  });

  it('never says yes past a number the site states, hitched or not', async () => {
    let hitched = 0;
    await fc.assert(
      fc.property(siteArbitrary, vehicleArbitrary, (site, rig) => {
        if (verdict(site, rig) !== 'yes') return;
        if (rig.combinedFt !== undefined) hitched++;
        const whole = rig.combinedFt ?? rig.lengthFt;
        const { limitFt } = equipmentFor(siteColumns([site]), 0, rig.type);
        const hasLimit = !Number.isNaN(limitFt);
        expect(whole).toBeLessThanOrEqual(site.maximum ?? Infinity);
        expect(whole).toBeLessThanOrEqual(site.driveway ?? Infinity);
        if (hasLimit) expect(rig.lengthFt).toBeLessThanOrEqual(limitFt);
        // A yes rests on a published limit, never on a driveway alone.
        else expect(site.maximum).toBeDefined();
        if (isTowed(rig) && rig.combinedFt === undefined && !hasLimit) {
          expect(site.maximum).toBeGreaterThanOrEqual(rig.lengthFt + 25);
        }
      }),
      RUNS,
    );
    expect(hitched).toBeGreaterThan(100);
  });

  it('never confirms a tent longer than both sides of the pad', async () => {
    await fc.assert(
      fc.property(siteArbitrary, fc.integer({ min: 6, max: 21 }), (site, lengthFt) => {
        if (site.tentPadLength === undefined || site.tentPadWidth === undefined) return;
        if (lengthFt > site.tentPadLength && lengthFt > site.tentPadWidth) {
          expect(verdict(site, { type: 'tent', lengthFt })).not.toBe('yes');
        }
      }),
      RUNS,
    );
  });

  it('gives one whole sentence for every verdict', async () => {
    const seen = new Set<Fit>();
    await fc.assert(
      fc.property(siteArbitrary, rigArbitrary, (site, rig) => {
        seen.add(verdict(site, rig));
        const basis = describeFit(siteColumns([site]), 0, rig);
        expect(basis).toMatch(/^[A-Z][^\n]*\.$/);
        expect(basis).not.toMatch(/NaN|undefined|null|-1 ft/);
      }),
      RUNS,
    );
    expect([...seen].sort()).toEqual(['no', 'unknown', 'yes']);
  });
});

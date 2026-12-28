/**
 * @fileoverview Tests for the site filters over made-up sites: which filter a site
 * fails, whether a missing value or a published one is to blame, and the sites of
 * each facility.
 * @module tests/services/query/site-filters.test
 */

import { describe, expect, it } from 'vitest';
import { nameRig } from '@/services/query/fit.js';
import {
  describeFlagOnly,
  describeUnstated,
  limitFt,
  type SiteCriteria,
  SiteFilters,
  SiteIndex,
} from '@/services/query/site-filters.js';
import { type SiteSpec, siteColumns } from './site-columns.js';

const filtersOver = (sites: readonly SiteSpec[], criteria: Partial<SiteCriteria>) =>
  new SiteFilters(siteColumns(sites), {
    drivewayEntries: [],
    hookups: [],
    siteTypes: [],
    usage: 'any',
    waterProximities: [],
    ...criteria,
  });

/** For each site: the filter's verdict, and whether the site states the value. */
const verdicts = (criteria: Partial<SiteCriteria>, sites: readonly SiteSpec[]) => {
  const filters = filtersOver(sites, criteria);
  expect(filters.names).toHaveLength(1);
  return sites.map((_, index) => {
    if (filters.judge(index).failed === 0) return 'passes';
    return filters.isStated(0, index) ? 'fails' : 'unstated';
  });
};

describe('one filter', () => {
  it('needs every hookup, and is open only while none is known to be missing', () => {
    const sites: SiteSpec[] = [
      { electric: true, water: true },
      { electric: true, water: false },
      { electric: true },
      // It has no electricity, so what it says about water changes nothing.
      { electric: false },
      { electric: false, water: true },
    ];
    expect(verdicts({ hookups: ['electric', 'water'] }, sites)).toEqual([
      'passes',
      'fails',
      'unstated',
      'fails',
      'fails',
    ]);
    expect(verdicts({ hookups: ['sewer'] }, [{ sewer: true }, { sewer: false }, {}])).toEqual([
      'passes',
      'fails',
      'unstated',
    ]);
  });

  it('compares the highest amperage, and asks only electric sites for one', () => {
    expect(
      verdicts({ minAmps: 30 }, [
        { electric: true, maxAmps: 50 },
        { electric: true, maxAmps: 30 },
        { electric: true, maxAmps: 20 },
        { electric: true },
        { electric: false },
      ]),
    ).toEqual(['passes', 'passes', 'fails', 'unstated', 'fails']);
  });

  it('compares the most people a site takes', () => {
    expect(verdicts({ minPeople: 8 }, [{ people: 8 }, { people: 7 }, {}])).toEqual([
      'passes',
      'fails',
      'unstated',
    ]);
  });

  it('checks both occupancy bounds and only needs a maximum if the minimum allows the party', () => {
    const group = { requiredMinPeople: 15, people: 30 };
    for (const partySize of [15, 30]) expect(verdicts({ partySize }, [group])).toEqual(['passes']);
    for (const partySize of [14, 31]) expect(verdicts({ partySize }, [group])).toEqual(['fails']);
    expect(
      verdicts({ partySize: 1 }, [
        { requiredMinPeople: 1, people: 1 },
        { people: 8 },
        { requiredMinPeople: 1 },
        { requiredMinPeople: 2 },
        {},
      ]),
    ).toEqual(['passes', 'passes', 'unstated', 'fails', 'unstated']);
  });

  it('matches a site by its type or by what else it is', () => {
    const sites: SiteSpec[] = [
      { type: 'TENT ONLY NONELECTRIC' },
      { type: 'GROUP TENT ONLY AREA NONELECTRIC' },
      { type: 'GROUP EQUESTRIAN' },
      { type: 'CABIN ELECTRIC' },
    ];
    expect(verdicts({ siteTypes: ['tent_only'] }, sites)).toEqual([
      'passes',
      'passes',
      'fails',
      'fails',
    ]);
    expect(verdicts({ siteTypes: ['equestrian', 'cabin'] }, sites)).toEqual([
      'fails',
      'fails',
      'passes',
      'passes',
    ]);
    expect(verdicts({ siteTypes: ['group'] }, sites)).toEqual([
      'fails',
      'passes',
      'passes',
      'fails',
    ]);
  });

  it('takes any one of the driveway entries asked for', () => {
    const sites: SiteSpec[] = [
      { entry: 'back_in' },
      { entry: 'pull_through' },
      { entry: 'parallel' },
      {},
    ];
    expect(verdicts({ drivewayEntries: ['pull_through'] }, sites)).toEqual([
      'fails',
      'passes',
      'fails',
      'unstated',
    ]);
    expect(verdicts({ drivewayEntries: ['parallel', 'back_in'] }, sites)).toEqual([
      'passes',
      'fails',
      'passes',
      'unstated',
    ]);
  });

  it('takes any one kind of water, of the several a site can state', () => {
    const sites: SiteSpec[] = [
      { waterfront: ['lakefront'] },
      { waterfront: ['lakefront', 'riverfront'] },
      { waterfront: ['springs'] },
      { waterfront: [] },
      // A water hookup says nothing about where the site is.
      { water: true },
    ];
    expect(verdicts({ waterProximities: ['riverfront'] }, sites)).toEqual([
      'fails',
      'passes',
      'fails',
      'unstated',
      'unstated',
    ]);
    expect(verdicts({ waterProximities: ['springs', 'lakefront'] }, sites)).toEqual([
      'passes',
      'passes',
      'passes',
      'unstated',
      'unstated',
    ]);
  });

  it('reads accessible as marked or not, and pets as said or not', () => {
    const marked: SiteSpec[] = [{ accessibleBasis: 1 }, { accessibleBasis: 2 }, {}];
    expect(verdicts({ accessible: true }, marked)).toEqual(['passes', 'passes', 'fails']);
    expect(verdicts({ accessible: false }, marked)).toEqual(['fails', 'fails', 'passes']);
    const pets: SiteSpec[] = [{ pets: true }, { pets: false }, {}];
    expect(verdicts({ petsAllowed: true }, pets)).toEqual(['passes', 'fails', 'unstated']);
    expect(verdicts({ petsAllowed: false }, pets)).toEqual(['fails', 'passes', 'unstated']);
  });
});

describe('filters together', () => {
  const criteria = {
    hookups: ['water'],
    minPeople: 8,
    petsAllowed: true,
    rig: { type: 'trailer', lengthFt: 30 },
  } as const satisfies Partial<SiteCriteria>;
  const good: SiteSpec = { water: true, people: 8, pets: true, list: { Trailer: 30 } };

  it('names the bits of a verdict, the rig last', () => {
    const filters = filtersOver([good], criteria);
    expect(filters.names).toEqual(['hookups', 'min_people', 'pets_allowed', 'rig']);
    expect(filters.rigBit).toBe(0b1000);
    expect(filters.isActive).toBe(true);
  });

  it('names every filter after its input, and reports it as it ran', () => {
    const filters = filtersOver([], {
      ...criteria,
      accessible: true,
      drivewayEntries: ['pull_through', 'parallel'],
      minAmps: 30,
      siteTypes: ['rv'],
      waterProximities: ['island'],
    });
    expect(Object.keys(filters.applied)).toEqual(['usage', ...filters.names]);
    expect(filters.applied).toMatchObject({
      driveway_entry: ['pull_through', 'parallel'],
      water_proximity: ['island'],
    });
  });

  it('sets the bit of the one filter a site fails, and stops at two', () => {
    const filters = filtersOver(
      [good, { ...good, people: 7 }, { ...good, pets: false }, { water: false, people: 1 }],
      criteria,
    );
    expect(filters.judge(0)).toEqual({ failed: 0, fit: 'yes' });
    expect(filters.judge(1)).toEqual({ failed: 0b010, fit: 'yes' });
    expect(filters.judge(2)).toEqual({ failed: 0b100, fit: 'yes' });
    // It has no pet policy or equipment either, which nothing asks once two have failed.
    expect(filters.judge(3)).toEqual({ failed: 0b011, fit: undefined });
  });

  it('keeps a fit apart from the other filters', () => {
    const filters = filtersOver([{ ...good, list: { Trailer: 20 } }], criteria);
    expect(filters.judge(0)).toEqual({ failed: 0, fit: 'no' });
    expect(filters.passesAlone(3, 0)).toBe(false);
    expect(filters.passesAlone(0, 0)).toBe(true);
  });

  it('leaves usage out of the filters it names', () => {
    const sites: SiteSpec[] = [{}, { day: true }];
    const usages = (usage: SiteCriteria['usage']) => {
      const filters = filtersOver(sites, { usage });
      expect(filters.names).toEqual([]);
      expect(filters.isActive).toBe(false);
      expect(filters.applied).toEqual({ usage });
      return sites.map((_, index) => filters.hasUsage(index));
    };
    expect(usages('overnight')).toEqual([true, false]);
    expect(usages('day')).toEqual([false, true]);
    expect(usages('any')).toEqual([true, true]);
  });

  it('reports a rig under the names the input uses', () => {
    const applied = (rig: SiteCriteria['rig']) => filtersOver([], { rig }).applied.rig;
    expect(applied({ type: 'tent' })).toEqual({ type: 'tent' });
    expect(applied({ type: 'van', lengthFt: 19, combinedFt: 30 })).toEqual({
      type: 'van',
      length_ft: 19,
      combined_length_ft: 30,
    });
  });
});

describe('limitFt', () => {
  const sites = siteColumns([
    { maximum: 50, list: { Trailer: 26 } },
    { maximum: 50, list: { Trailer: null } },
    { list: { Trailer: null } },
  ]);
  it('is the rig’s own limit, else the maximum vehicle length', () => {
    const trailer = { type: 'trailer', lengthFt: 20 } as const;
    expect([0, 1, 2].map((index) => limitFt(sites, index, trailer))).toEqual([26, 50, Number.NaN]);
    expect(limitFt(sites, 0, undefined)).toBe(50);
    expect(limitFt(sites, 0, { type: 'tent' })).toBeNaN();
  });
});

describe('the sentences', () => {
  it('name a rig with its length when it has one', () => {
    expect(nameRig({ type: 'fifth_wheel', lengthFt: 38 })).toBe('38 ft fifth wheel');
    expect(nameRig({ type: 'tent' })).toBe('tent');
  });

  it('list each filter with sites that don’t state its value', () => {
    const names = ['hookups', 'min_amps', 'min_people'];
    expect(describeUnstated(names, [])).toEqual([]);
    expect(describeUnstated(names, [0, 0, 0])).toEqual([]);
    expect(describeUnstated(names, [1200, 0, 1])).toEqual([
      "Otherwise matching sites left out because RIDB doesn't state the value: 1,200 sites by hookups and 1 site by min_people.",
    ]);
  });

  it('count what only the flag marks', () => {
    expect(describeFlagOnly(0)).toEqual([]);
    expect(describeFlagOnly(1)[0]).toMatch(/^1 matching site is marked accessible only by a flag/);
    expect(describeFlagOnly(2)[0]).toMatch(/^2 matching sites are marked/);
  });
});

describe('SiteIndex', () => {
  it('groups sites by facility, in whatever order they come', () => {
    const index = new SiteIndex(siteColumns([5, 2, 5, 9, 2, 5].map((facility) => ({ facility }))));
    expect([...index.of(5)]).toEqual([0, 2, 5]);
    expect([...index.of(2)]).toEqual([1, 4]);
    expect([...index.of(9)]).toEqual([3]);
  });

  it('has none for a facility without sites, before, between, or past the others', () => {
    const index = new SiteIndex(siteColumns([{ facility: 2 }, { facility: 4 }]));
    for (const rowid of [1, 3, 5, 6, 1000]) expect([...index.of(rowid)]).toEqual([]);
    expect([...new SiteIndex(siteColumns([])).of(1)]).toEqual([]);
  });
});

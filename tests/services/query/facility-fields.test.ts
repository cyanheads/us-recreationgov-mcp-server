/**
 * @fileoverview Tests for the fields every facility row carries, over fixture
 * facilities whose place or history is missing, repaired, or borrowed.
 * @module tests/services/query/facility-fields.test
 */

import { describe, expect, it } from 'vitest';
import { getDirectory } from '@/services/directory/directory-store.js';
import type { FacilityRow } from '@/services/directory/types.js';
import {
  type FacilityListRow,
  facilityFields,
  readFacilityRows,
} from '@/services/query/facility-fields.js';
import { useDirectory } from '../../tools/harness.js';

const LOCK_8 = '22e27bba-f6a1-11ea-ab86-ea94e31cc891';

describe('facilityFields', () => {
  useDirectory();

  async function fieldsOf(id: string, distanceMiles?: number) {
    using directory = await getDirectory(new AbortController().signal);
    const row = readFacilityRows(directory, [id]).get(id);
    if (!row) throw new Error(`No facility ${id}.`);
    return facilityFields(directory, row, distanceMiles);
  }

  it('leaves out an area the export doesn’t hold, and says the point was repaired', async () => {
    // Published as latitude -87.78, longitude 32.895.
    expect(await fieldsOf(LOCK_8)).toEqual({
      facility_id: LOCK_8,
      name: 'Lock 8 Park Day Use Passes',
      states: ['AL'],
      state_source: 'coordinates',
      latitude: 32.89521,
      longitude: -87.780627,
      coordinates_source: 'corrected',
      reservable: true,
      booking_url: `https://www.recreation.gov/activitypass/${LOCK_8}`,
      bookings_fy: 152,
    });
  });

  it('has no state for a place outside every one', async () => {
    const fields = await fieldsOf('210635');
    expect(fields).toMatchObject({ states: [], latitude: 48.8719, longitude: 2.2188 });
    for (const absent of ['state_source', 'coordinates_source', 'bookings_fy', 'distance_miles']) {
      expect(fields).not.toHaveProperty(absent);
    }
  });

  it('has no point for one without coordinates or sites', async () => {
    const fields = await fieldsOf('238992');
    expect(fields).toMatchObject({ states: ['ID', 'UT', 'WY'], state_source: 'address' });
    expect(fields).not.toHaveProperty('latitude');
    expect(fields).not.toHaveProperty('longitude');
  });

  it('takes a point from the sites, and says so', async () => {
    const fields = await fieldsOf('10314707');
    expect(fields.coordinates_source).toBe('sites');
    expect(fields.latitude).toBeGreaterThan(24);
    // One booking is a published count, not an absence.
    expect(fields.bookings_fy).toBe(1);
  });

  it('counts bookings without the lottery’s applications', async () => {
    // The lottery took 37,851 applications.
    expect((await fieldsOf('233273')).bookings_fy).toBe(4456);
  });

  it('rounds a distance to a tenth, 0 included', async () => {
    expect((await fieldsOf('210635', 15.751)).distance_miles).toBe(15.8);
    expect((await fieldsOf('210635', 0)).distance_miles).toBe(0);
  });
});

describe('readFacilityRows', () => {
  useDirectory();

  it('reads the rows there are, with the extra columns asked for', async () => {
    using directory = await getDirectory(new AbortController().signal);
    const rows = readFacilityRows<FacilityListRow & Pick<FacilityRow, 'raw_type'>>(
      directory,
      ['210635', 'nope', LOCK_8],
      ['raw_type'],
    );
    expect(rows.size).toBe(2);
    expect(rows.get('210635')?.raw_type).toBe('Cemetery and Memorial');
    expect(rows.get(LOCK_8)?.raw_type).toBe('Activity Pass');
    expect(readFacilityRows(directory, []).size).toBe(0);
  });
});

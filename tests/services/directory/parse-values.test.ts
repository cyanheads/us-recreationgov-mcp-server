/**
 * @fileoverview Tests for the parsers of hand-typed values: every accepted form
 * in the design's parsing table, with neighbours that must stay unknown. Values
 * are ones the export publishes unless a comment says otherwise.
 * @module tests/services/directory/parse-values.test
 */

import { describe, expect, it } from 'vitest';
import {
  cleanText,
  isPhrase,
  parseAddress,
  parseAmps,
  parseClearanceFt,
  parseDate,
  parseDrivewayEntry,
  parseDrivewaySurface,
  parseDurationMinutes,
  parseEffort,
  parseEmail,
  parseEquipmentLimit,
  parseFlag,
  parseHookups,
  parseLengthFt,
  parseMiles,
  parsePeople,
  parsePetsAllowed,
  parsePhone,
  parsePoint,
  parseShade,
  parseSteps,
  parseVehicleAccess,
  parseVehicles,
  parseWaterProximity,
  parseYesNo,
} from '@/services/directory/parse-values.js';
import { LISTED_WITHOUT_LENGTH } from '@/services/directory/types.js';

const RIGHT_QUOTE = String.fromCodePoint(0x2019);

describe('parseLengthFt', () => {
  it.each([
    ['35', 35],
    ["35'", 35],
    [`35${RIGHT_QUOTE}`, 35],
    ['50 ft', 50],
    ['70FT', 70],
    ['30 feet', 30],
    ['67 ft.', 67],
    ['040 ft.', 40],
    ['54.83', 54.83],
    ['  35  ', 35],
  ])('reads the single length %j', (raw, feet) => {
    expect(parseLengthFt(raw)).toBe(feet);
  });

  it.each([
    ['53 ft 5 in', 53.4],
    ['59 ft 6 in', 59.5],
    ['48ft 8 in', 48.7],
    ['199 ft 4 in', 199.3],
    ['53\'5"', 53.4], // not in the export
  ])('reads feet and inches %j', (raw, feet) => {
    expect(parseLengthFt(raw)).toBe(feet);
  });

  it.each([
    ['10x24', 24],
    ['40 x 12', 40],
    ['50 ft x 60 ft', 60],
    ["55'x22'", 55],
    ['85 feet x 25 feet', 85],
    ['35x75', 75],
  ])('takes the larger side of %j', (raw, feet) => {
    expect(parseLengthFt(raw)).toBe(feet);
  });

  it.each([
    ['35-40', 35],
    ['20-25 ', 20],
    ['40 - 35', 35], // not in the export
  ])('takes the smaller end of the range %j', (raw, feet) => {
    expect(parseLengthFt(raw)).toBe(feet);
  });

  it.each([
    ['50 +', 50],
    ['70+', 70],
  ])('reads the open length %j', (raw, feet) => {
    expect(parseLengthFt(raw)).toBe(feet);
  });

  it.each([
    ['0', null],
    ['0.000000', null],
    ['1', 1],
    ['98', 98],
    ['99', null],
    ['99.000000', null],
    ['99 ft', null],
    ['100', 100],
    ['200', 200],
    ['200.5', null],
    ['201', null],
  ])('treats %j as stated or not', (raw, feet) => {
    expect(parseLengthFt(raw)).toBe(feet);
  });

  it.each([
    undefined,
    '',
    '   ',
    '-2',
    'N/A',
    'NaN',
    'None ',
    'One Car',
    '25 RV/Trailer',
    '46, 38, 38 ',
    "45' & 35'",
    '20L x 80W',
    '52/77',
    '58(025)-66(026)',
    '18,874 total site sf',
    'underwater at this time',
    '13 ffet',
    '10 x 24 x 3', // not in the export
    '1e2', // not in the export
    '35 m', // not in the export
  ])('leaves %j unknown', (raw) => {
    expect(parseLengthFt(raw)).toBeNull();
  });

  // Splitting the digits would read 480 inches, 40 ft, as 48 ft 0 in. None is in the export.
  it.each(['36 in', '120 inches', '480 in', '420"'])(
    'does not read the inches of %j as feet',
    (raw) => {
      expect(parseLengthFt(raw)).toBeNull();
    },
  );
});

describe('parseEquipmentLimit', () => {
  it.each([
    ['46.000000', 46],
    ['0.000000', LISTED_WITHOUT_LENGTH],
    ['99.000000', LISTED_WITHOUT_LENGTH],
    ['', LISTED_WITHOUT_LENGTH],
    [undefined, LISTED_WITHOUT_LENGTH],
  ])('reads %j as %j', (raw, limit) => {
    expect(parseEquipmentLimit(raw)).toBe(limit);
  });
});

describe('parseClearanceFt', () => {
  it.each([
    ['14', 14],
    ["10'", 10],
    ['13 feet', 13],
    ['13 ft 6 in', 13.5],
    ['20+', 20],
    ['1', 1],
    ['60', 60],
  ])('reads %j', (raw, feet) => {
    expect(parseClearanceFt(raw)).toBe(feet);
  });

  it.each([
    '0',
    '0.9',
    '60.5',
    '99',
    '100',
    'Infinate',
    'Infinite',
    'open',
    'no overhead cover',
    '13 ffet',
    '',
    undefined,
  ])('leaves %j unknown', (raw) => {
    expect(parseClearanceFt(raw)).toBeNull();
  });
});

describe('parseAmps', () => {
  it.each([
    ['50', [50]],
    ['20/30/50', [20, 30, 50]],
    ['50/30/20', [20, 30, 50]],
    ['50 /20/30/50', [20, 30, 50]],
    ['20 /20', [20]],
    ['/15', [15]],
    ['15 amp', [15]],
    ['100', [100]],
    ['5/15/20/30', [15, 20, 30]],
  ])('reads %j', (raw, amps) => {
    expect(parseAmps(raw)).toEqual(amps);
  });

  it.each([
    '5',
    '40',
    '5030',
    'N/A',
    'No',
    'Yes',
    'Electricity Hookup',
    '50 gallons',
    '',
    undefined,
  ])('finds no amps in %j', (raw) => {
    expect(parseAmps(raw)).toEqual([]);
  });
});

describe('parseYesNo', () => {
  it.each([
    ['Yes', true],
    ['yes', true],
    ['Y', true],
    ['Water Hookup', true],
    ['No', false],
    ['NO', false],
    ['no', false],
    ['N/A', null],
    ['', null],
    [undefined, null],
    ['Sewer Hookup', null],
    ['Yes, May to September', null],
    ['None', null],
  ])('reads %j as %j', (raw, value) => {
    expect(parseYesNo(raw, 'Water Hookup')).toBe(value);
  });
});

describe('parsePetsAllowed', () => {
  it.each([
    ['Yes', true],
    ['YES', true],
    ['Pets Allowed', true],
    ['Domestic,Horse', true],
    ['No', false],
    ['Horse', null],
    ['N/A', null],
    ['', null],
    [undefined, null],
  ])('reads %j as %j', (raw, value) => {
    expect(parsePetsAllowed(raw)).toBe(value);
  });
});

describe('parseHookups', () => {
  const nothing = { electricity: undefined, full: undefined, sewer: undefined, water: undefined };

  it.each([
    ['50', [50]],
    ['30', [30]],
    ['15', [15]],
    ['100', [100]],
    ['Full Hookup', []],
  ])('takes Full Hookup %j as water and sewer', (full, amps) => {
    expect(parseHookups({ ...nothing, full })).toEqual({ amps, sewer: true, water: true });
  });

  it('lets an attribute that says No beat Full Hookup', () => {
    expect(parseHookups({ ...nothing, full: '50', sewer: 'No' })).toEqual({
      amps: [50],
      sewer: false,
      water: true,
    });
    expect(parseHookups({ ...nothing, full: 'Full Hookup', water: 'NO' })).toEqual({
      amps: [],
      sewer: true,
      water: false,
    });
  });

  it.each(['No', 'N/A', '', undefined])('implies nothing from Full Hookup %j', (full) => {
    expect(parseHookups({ ...nothing, full })).toEqual({ amps: [], sewer: null, water: null });
  });

  it('merges the amps of both attributes', () => {
    expect(parseHookups({ ...nothing, electricity: '50/30', full: '15' }).amps).toEqual([
      15, 30, 50,
    ]);
  });

  it('keeps an unstated hookup unknown beside a stated one', () => {
    expect(parseHookups({ ...nothing, electricity: '30', water: 'Y' })).toEqual({
      amps: [30],
      sewer: null,
      water: true,
    });
  });
});

describe('parsePeople', () => {
  it.each([
    ['8', 8],
    ['08', 8],
    ['1', 1],
    ['6 Adults', 6],
  ])('reads %j', (raw, people) => {
    expect(parsePeople(raw)).toBe(people);
  });

  it.each(['0', '', undefined, 'N/A', '-1', '6-8', '2.5', 'six', '6 cars'])(
    'leaves %j unknown',
    (raw) => {
      expect(parsePeople(raw)).toBeNull();
    },
  );
});

describe('parseVehicles', () => {
  it.each([
    ['2', 2],
    ['0', 0],
  ])('reads %j', (raw, vehicles) => {
    expect(parseVehicles(raw)).toBe(vehicles);
  });

  it.each(['', undefined, 'N/A', 'N/a', '-1', '1.5', '2 cars'])('leaves %j unknown', (raw) => {
    expect(parseVehicles(raw)).toBeNull();
  });
});

describe('water beside the site', () => {
  it.each<[raw: string | undefined, kinds: string[]]>([
    ['Lakefront', ['lakefront']],
    ['Riverfront', ['riverfront']],
    ['Oceanfront', ['oceanfront']],
    ['Island', ['island']],
    ['Springs', ['springs']],
    ['Island,', ['island']],
    ['Lakefront,Riverfront', ['lakefront', 'riverfront']],
    ['Riverfront,Springs', ['riverfront', 'springs']],
    // Not published today: other orders, spacing, and a kind the server doesn't know.
    [' SPRINGS , riverfront,Riverfront', ['riverfront', 'springs']],
    ['Lakefront,Bayfront', ['lakefront']],
    ['Bayfront', []],
    ['N/A', []],
    ['', []],
    [undefined, []],
  ])('reads %j as %j', (raw, kinds) => {
    expect(parseWaterProximity(raw)).toEqual(kinds);
  });
});

describe('driveway and shade', () => {
  it.each([
    ['Back-In', 'back_in'],
    ['Back-in', 'back_in'],
    ['Back In', 'back_in'],
    ['BACK-IN', 'back_in'],
    ['Pull-Through', 'pull_through'],
    ['Pull-through', 'pull_through'],
    ['pull-through', 'pull_through'],
    ['Pull-Through ', 'pull_through'],
    ['Pull-Thru', 'pull_through'],
    ['Parallel', 'parallel'],
    ['N/A', null],
    ['Paved', null],
    ['', null],
    [undefined, null],
  ])('reads the driveway entry %j as %j', (raw, entry) => {
    expect(parseDrivewayEntry(raw)).toBe(entry);
  });

  it.each([
    ['Paved', 'paved'],
    ['GRAVEL', 'gravel'],
    ['Gravel ', 'gravel'],
    ['Grass', 'grass'],
    ['Pull-through', null],
    ['Slight', null],
    ['N/A', null],
    [undefined, null],
  ])('reads the driveway surface %j as %j', (raw, surface) => {
    expect(parseDrivewaySurface(raw)).toBe(surface);
  });

  it.each([
    ['Full', 'full'],
    ['Partial', 'partial'],
    ['Yes', 'yes'],
    ['Shade ', 'yes'],
    ['No', 'no'],
    ['NO', 'no'],
    ['', null],
    ['Mostly', null],
    [undefined, null],
  ])('reads the shade %j as %j', (raw, shade) => {
    expect(parseShade(raw)).toBe(shade);
  });
});

describe('parseVehicleAccess', () => {
  it.each([
    ['Drive-In', true],
    ['Drive-Up', true],
    ['Hike-In,Drive-In', true],
    ['N/A', true],
    ['', true],
    [undefined, true],
    ['Hike-In', false],
    ['Walk-In', false],
    ['Boat In', false],
    ['Bike', false],
    ['Hike-In,Boat-In', false],
  ])('reads %j as reachable by vehicle: %j', (raw, reachable) => {
    expect(parseVehicleAccess(raw)).toBe(reachable);
  });
});

describe('parsePoint', () => {
  it('reads a pair', () => {
    expect(parsePoint('35.636905', '-83.936143')).toEqual({ lat: 35.636905, lon: -83.936143 });
  });

  it('keeps a swapped pair, so the locator can repair it', () => {
    expect(parsePoint('-111.415075', '37.793525')).toEqual({ lat: -111.415075, lon: 37.793525 });
  });

  it('keeps a pair with only one zero', () => {
    expect(parsePoint('0.000000', '-78.5')).toEqual({ lat: 0, lon: -78.5 });
  });

  it.each([
    ['0.000000', '0.000000'],
    ['0', '0'],
    ['', ''],
    ['35.6', ''],
    [undefined, '-83.9'],
    ['north', '-83.9'],
    ['35.6', 'Infinity'],
    ['35.6', '-180.1'],
    ['181', '-83.9'],
  ])('finds no point in %j, %j', (latitude, longitude) => {
    expect(parsePoint(latitude, longitude)).toBeNull();
  });
});

describe('tour values', () => {
  it.each([
    ['Easy', 'easy'],
    ['Moderately easy', 'easy'],
    ['Moderate', 'moderate'],
    ['Moderately difficult', 'strenuous'],
    ['Moderately Strenuous', 'strenuous'],
    ['Difficult', 'strenuous'],
    ['Strenuous', 'strenuous'],
    ['Very strenuous', 'strenuous'],
    ['Varies', null],
    ['', null],
    [undefined, null],
  ])('grades the effort %j as %j', (raw, effort) => {
    expect(parseEffort(raw)).toBe(effort);
  });

  it.each([
    ['75', 75],
    ['2', 2],
    ['1', null],
    ['0', null],
    ['', null],
    ['90 minutes', null],
    [undefined, null],
  ])('reads the duration %j as %j', (raw, minutes) => {
    expect(parseDurationMinutes(raw)).toBe(minutes);
  });

  it.each([
    ['670', 670],
    ['1', 1],
    ['0', null],
    ['about 40', null],
    [undefined, null],
  ])('reads the step count %j as %j', (raw, steps) => {
    expect(parseSteps(raw)).toBe(steps);
  });

  it.each([
    ['4', 4],
    ['.25', 0.25],
    ['0.75', 0.75],
    ['3.', 3],
    ['0', 0],
    ['', null],
    ['.', null],
    ['2 miles', null],
    [undefined, null],
  ])('reads the distance %j as %j', (raw, miles) => {
    expect(parseMiles(raw)).toBe(miles);
  });
});

describe('export columns', () => {
  it.each([
    ['true', true],
    ['TRUE', true],
    ['false', false],
    ['1', false],
    ['', false],
    [undefined, false],
  ])('reads the flag %j as %j', (raw, flag) => {
    expect(parseFlag(raw)).toBe(flag);
  });

  it.each([
    ['2026-08-14', '2026-08-14'],
    ['2026-08-14T10:00:00Z', '2026-08-14'],
    ['08/14/2026', null],
    ['', null],
    [undefined, null],
  ])('reads the date %j as %j', (raw, date) => {
    expect(parseDate(raw)).toBe(date);
  });

  it.each([
    [' Loop A ', 'Loop A'],
    ['', null],
    ['  ', null],
    ['N/A', null],
    ['  n/a', null],
    ['null', null],
    ['undefined', null],
    ['N/A in winter', 'N/A in winter'],
    [undefined, null],
  ])('cleans the text %j to %j', (raw, text) => {
    expect(cleanText(raw)).toBe(text);
  });
});

describe('isPhrase', () => {
  it.each(['N', 'no', 'Yes', 'y.', '(none)', ' undefined ', '--', '', '!No!!'])(
    'finds nothing said in %j',
    (text) => {
      expect(isPhrase(text)).toBe(false);
    },
  );

  it.each(['No ramps', 'Yes, at the lodge', 'nope', 'yes no', '2'])('keeps %j', (text) => {
    expect(isPhrase(text)).toBe(true);
  });
});

describe('parsePhone', () => {
  it('sets several numbers apart where the source has tags', () => {
    expect(
      parsePhone(
        'Visitor Center: 555-555-0100 <p> Office: 555-555-0101<p> Store:<br/>555-555-0102</p>',
      ),
    ).toBe('Visitor Center: 555-555-0100; Office: 555-555-0101; Store:; 555-555-0102');
    expect(parsePhone('<p>1111111111</p>')).toBeNull();
  });

  it.each([
    '1111111111', // 95 areas on 2026-12-21, many of them national forests
    '11111111111',
    '111-111-1111',
    '000-000-0000',
    '(000) 000-0000',
    '{}',
    'TBD',
    'none',
    'N/A',
    ' ',
    undefined,
  ])('reads %j as no number', (raw) => {
    expect(parsePhone(raw)).toBeNull();
  });

  it.each([
    '555-555-0100',
    ' (555) 555-0100 ',
    '555-555-CAMP',
    '555-555-0100 ext. 5',
    'No direct line, see park number',
  ])('keeps %j as published', (raw) => {
    expect(parsePhone(raw)).toBe(raw.trim());
  });
});

describe('parseAddress', () => {
  it.each([
    [
      'Shenandoah National Park Headquarters,<br>3655 U.S. Highway 211 East',
      'Shenandoah National Park Headquarters, 3655 U.S. Highway 211 East',
    ],
    [
      'c/o Cades Cove Ranger Station<p>10042 Campground Drive</p>',
      'c/o Cades Cove Ranger Station, 10042 Campground Drive',
    ],
    [
      'Price Field Office - Desolation River  <br />    125 South 600 West ',
      'Price Field Office - Desolation River, 125 South 600 West',
    ],
    ['Suite 10 - Savannah, GA   331405 <br>', 'Suite 10 - Savannah, GA   331405'],
  ])('sets the parts of %j apart with one comma', (raw, address) => {
    expect(parseAddress(raw)).toBe(address);
  });

  it('sets its lines apart with one comma, and leaves out blanks and placeholders', () => {
    expect(parseAddress('3860 Tollgate Blvd., ', 'Suite 300', '')).toBe(
      '3860 Tollgate Blvd., Suite 300',
    );
    expect(parseAddress('PO BOX 577', ' N/A ', undefined, 'Lee Vining')).toBe(
      'PO BOX 577, Lee Vining',
    );
  });

  it.each([
    'EPHRAIM,',
    '115 WEST CANYON ROAD,',
    'Jarbidge Field Office\nBurley Field Office',
    'Highway 12 & 5th Street',
  ])('keeps %j as published', (raw) => {
    expect(parseAddress(raw)).toBe(raw);
  });

  it.each([undefined, ' ', 'N/A', '<br>', '<p> </p>'])('reads %j as none', (raw) => {
    expect(parseAddress(raw)).toBeNull();
  });
});

describe('parseEmail', () => {
  it.each([
    ['office@agency.example', 'office@agency.example'],
    [' office@agency.example. ', 'office@agency.example'],
    ["o'hara@agency.example", "o'hara@agency.example"],
    ['office@yahoo-lodge.example', 'office@yahoo-lodge.example'],
  ])('keeps the office address %j', (raw, email) => {
    expect(parseEmail(raw)).toEqual({ email, withheld: false });
  });

  it.each(['host@gmail.com', 'Host@GMAIL.com', 'host@yahoo.co.uk', 'host@aol.com.'])(
    'withholds the personal address %j',
    (raw) => {
      expect(parseEmail(raw)).toEqual({ email: null, withheld: true });
    },
  );

  it.each([
    'N/A',
    'None',
    '',
    undefined,
    'www.nps.example/hale',
    'https://www.fs.example/coconino/',
    'office@agency',
    'a@agency.example, b@agency.example',
    'a@agency.example;host@gmail.com',
    'Location does not have its own email. Use office@agency.example',
  ])('finds no address in %j', (raw) => {
    expect(parseEmail(raw)).toEqual({ email: null, withheld: false });
  });
});

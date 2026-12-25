/**
 * @fileoverview Parsers for RIDB's hand-typed values. Each trims, lower-cases,
 * and matches a whole-string form; anything else is null, meaning unknown. The
 * raw text stays available in the campsite's `attributes`.
 * @module services/directory/parse-values
 */

import {
  type DrivewayEntry,
  type DrivewaySurface,
  LISTED_WITHOUT_LENGTH,
  type Shade,
  type TourEffort,
  WATER_PROXIMITIES,
  type WaterProximity,
} from './types.js';

/** Placeholder RIDB publishers type into length fields; some "99 ft" sites have 20-ft driveways. */
const LENGTH_PLACEHOLDER_FT = 99;
const MAX_PLAUSIBLE_LENGTH_FT = 200;
const MAX_PLAUSIBLE_CLEARANCE_FT = 60;

/** Amperages of real pedestals. RIDB's `5` is a typo or a placeholder. */
const KNOWN_AMPS: ReadonlySet<number> = new Set([15, 20, 30, 50, 100]);

const NUMBER = String.raw`(\d+(?:\.\d+)?)`;
const FOOT_MARK = String.raw`(?:'|ft\.?|feet|foot)`;
const FEET = `\\s*${FOOT_MARK}?\\s*`;
/** Inches count only after a foot mark: `480 in` alone is not 48 ft 0 in. */
const SINGLE_LENGTH = new RegExp(
  `^${NUMBER}(?:\\s*${FOOT_MARK}\\s*(?:${NUMBER}\\s*(?:"|in\\.?|inches))?)?$`,
);
const TWO_SIDES = new RegExp(`^${NUMBER}${FEET}x\\s*${NUMBER}${FEET}$`);
const LENGTH_RANGE = new RegExp(`^${NUMBER}\\s*-\\s*${NUMBER}${FEET}$`);
const OPEN_LENGTH = new RegExp(`^${NUMBER}\\s*\\+$`);

/** `N/A` also comes as `NA`, `n?a`, `na/`, and `-na`. */
const PLACEHOLDER_TEXT = /^-?(?:null|n[/?]?a\/?|nan|undefined)$/i;

/** Trimmed text, or null for blank and for the placeholders RIDB exports as text. */
export function cleanText(raw: string | undefined): string | null {
  const text = raw?.trim();
  return !text || PLACEHOLDER_TEXT.test(text) ? null : text;
}

/** Text unless it is only the word `None`, which some publishers type into a field they leave empty. */
export function unlessNone(text: string | null): string | null {
  return text !== null && /^none$/i.test(text) ? null : text;
}

/** False for a yes/no, `none`, or `undefined` alone, which in a text field says nothing a person can use. */
export function isPhrase(text: string): boolean {
  return !/^\W*(?:(?:n|no|y|yes|none|undefined)\W*)?$/i.test(text);
}

/** The parts of a value that the source sets apart with HTML tags. */
const taggedParts = (raw: string | undefined): string[] =>
  raw?.split(/<[^<>]*>/).flatMap((part) => part.trim() || []) ?? [];

/** Joins parts with a mark and a space, and doesn't repeat a mark that a part already ends in. */
const joinParts = (parts: readonly string[], mark: ',' | ';'): string =>
  parts
    .map((part, i) => (i === parts.length - 1 || part.endsWith(mark) ? part : `${part}${mark}`))
    .join(' ');

/** An address field, or several as one, on one line: a comma stands where the source has a tag or a new field. */
export function parseAddress(...fields: (string | undefined)[]): string | null {
  const parts = fields.flatMap(taggedParts).flatMap((part) => cleanText(part) ?? []);
  return parts.length > 0 ? joinParts(parts, ',') : null;
}

/** A phone number as published, or null for what publishers type when they have none, such as `1111111111` or `TBD`. */
export function parsePhone(raw: string | undefined): string | null {
  // Some hold several numbers, with tags between them.
  const text = unlessNone(cleanText(joinParts(taggedParts(raw), ';')));
  if (text === null || /^tbd$/i.test(text)) return null;
  // Of its letters and digits, a number has more than one kind.
  return new Set(text.match(/[\p{L}\p{N}]/gu)).size > 1 ? text : null;
}

/** Lower case, single spaces, straight apostrophes. Single spaces also keep the patterns below linear. */
const fold = (raw: string | undefined) =>
  raw?.trim().toLowerCase().replace(/\s+/g, ' ').replaceAll('\u{2019}', "'");

/**
 * Feet as typed, before any plausibility check: a single length, two sides (the
 * larger, since they come in both orders), a range (the smaller end), or an open
 * `50 +`. Inches round to a tenth of a foot.
 */
function parseFeet(raw: string | undefined): number | null {
  const text = fold(raw);
  if (!text) return null;
  const single = SINGLE_LENGTH.exec(text);
  if (single) {
    const feet = Number(single[1]);
    return single[2] === undefined ? feet : Math.round((feet + Number(single[2]) / 12) * 10) / 10;
  }
  const sides = TWO_SIDES.exec(text);
  if (sides) return Math.max(Number(sides[1]), Number(sides[2]));
  const range = LENGTH_RANGE.exec(text);
  if (range) return Math.min(Number(range[1]), Number(range[2]));
  const open = OPEN_LENGTH.exec(text);
  return open ? Number(open[1]) : null;
}

/** A stated length limit in feet; 0, exactly 99, and anything over 200 read as not stated. */
function statedLength(feet: number | null): number | null {
  return feet !== null &&
    feet > 0 &&
    feet !== LENGTH_PLACEHOLDER_FT &&
    feet <= MAX_PLAUSIBLE_LENGTH_FT
    ? feet
    : null;
}

/** Max Vehicle Length, Driveway Length, or Site Length in feet. */
export function parseLengthFt(raw: string | undefined): number | null {
  return statedLength(parseFeet(raw));
}

/**
 * An equipment row's `MaxLength` as its `eq_*` column value: the limit in feet,
 * or {@link LISTED_WITHOUT_LENGTH} when the row states none.
 */
export function parseEquipmentLimit(raw: string | undefined): number {
  return statedLength(parseFeet(raw)) ?? LISTED_WITHOUT_LENGTH;
}

/** Overhead clearance in feet, 1 to 60; `100` and `Infinate` mean open sky, not a measurement. */
export function parseClearanceFt(raw: string | undefined): number | null {
  const feet = parseFeet(raw);
  return feet !== null && feet >= 1 && feet <= MAX_PLAUSIBLE_CLEARANCE_FT ? feet : null;
}

const AMPS_FORM = /^\/? ?\d+(?: ?amps?)?(?:(?: ?[/,] ?| )\d+(?: ?amps?)?)*$/;

/** Amperages named in an Electricity Hookup or Full Hookup value, distinct and ascending. */
export function parseAmps(raw: string | undefined): number[] {
  const text = fold(raw);
  if (!text || !AMPS_FORM.test(text)) return [];
  const amps = new Set(
    (text.match(/\d+/g) ?? []).map(Number).filter((value) => KNOWN_AMPS.has(value)),
  );
  return [...amps].sort((a, b) => a - b);
}

/**
 * A yes/no attribute. RIDB also writes the attribute's own name as its value,
 * meaning yes. Null is unknown, never false.
 */
export function parseYesNo(raw: string | undefined, attributeName: string): boolean | null {
  const text = fold(raw);
  switch (text) {
    case 'yes':
    case 'y':
    case attributeName.toLowerCase():
      return true;
    case 'no':
    case 'n':
      return false;
    default:
      return null;
  }
}

/** Pets Allowed: `Domestic,Horse` includes household pets; `Horse` alone says nothing about them. */
export function parsePetsAllowed(raw: string | undefined): boolean | null {
  return fold(raw) === 'domestic,horse' ? true : parseYesNo(raw, 'Pets Allowed');
}

/** Hookups read together, since a Full Hookup value implies water and sewer and can name the amps. */
export interface Hookups {
  amps: number[];
  sewer: boolean | null;
  water: boolean | null;
}

/** Combines the four hookup attributes; an attribute of its own saying No beats Full Hookup. */
export function parseHookups(values: {
  electricity: string | undefined;
  full: string | undefined;
  sewer: string | undefined;
  water: string | undefined;
}): Hookups {
  const fullAmps = parseAmps(values.full);
  const isFull = fullAmps.length > 0 || parseYesNo(values.full, 'Full Hookup') === true;
  const amps = new Set([...parseAmps(values.electricity), ...fullAmps]);
  const implied = isFull ? true : null;
  return {
    amps: [...amps].sort((a, b) => a - b),
    sewer: parseYesNo(values.sewer, 'Sewer Hookup') ?? implied,
    water: parseYesNo(values.water, 'Water Hookup') ?? implied,
  };
}

/**
 * A count as typed. More than six digits is a slip of the keyboard, and the
 * integer columns can't hold every such number.
 */
function wholeNumber(raw: string | undefined): number | null {
  const text = raw?.trim();
  return text && /^\d{1,6}$/.test(text) ? Number(text) : null;
}

/** Max Num of People: a whole number above 0; `6 Adults` reads as 6. */
export function parsePeople(raw: string | undefined): number | null {
  return wholeNumber(fold(raw)?.replace(/\s*(?:adults?|people|persons?)$/, '')) || null;
}

/** Max Num of Vehicles: a whole number, 0 included, since the federal standard allows it. */
export function parseVehicles(raw: string | undefined): number | null {
  return wholeNumber(raw);
}

/** Driveway Entry. */
export function parseDrivewayEntry(raw: string | undefined): DrivewayEntry | null {
  switch (fold(raw)?.replaceAll('-', ' ')) {
    case 'back in':
      return 'back_in';
    case 'pull through':
    case 'pull thru':
      return 'pull_through';
    case 'parallel':
      return 'parallel';
    default:
      return null;
  }
}

/** Driveway Surface. */
export function parseDrivewaySurface(raw: string | undefined): DrivewaySurface | null {
  const text = fold(raw);
  return text === 'paved' || text === 'gravel' || text === 'grass' ? text : null;
}

/** Shade; the attribute's own name as its value means yes. */
export function parseShade(raw: string | undefined): Shade | null {
  const text = fold(raw);
  if (text === 'full' || text === 'partial') return text;
  const shaded = parseYesNo(raw, 'Shade');
  return shaded === null ? null : shaded ? 'yes' : 'no';
}

/** Proximity to Water: every kind a value names, alone or in a list. What isn't recognized is skipped. */
export function parseWaterProximity(raw: string | undefined): WaterProximity[] {
  const parts = new Set(
    fold(raw)
      ?.split(',')
      .map((part) => part.trim()),
  );
  return WATER_PROXIMITIES.filter((kind) => parts.has(kind));
}

/** False when Site Access names hiking, walking, boating, or biking in and doesn't also name driving. */
export function parseVehicleAccess(raw: string | undefined): boolean {
  const text = fold(raw) ?? '';
  return !/hike|walk|boat|bike/.test(text) || text.includes('drive');
}

/** A coordinate pair; 0,0 and anything off the globe mean none. */
export function parsePoint(
  latitude: string | undefined,
  longitude: string | undefined,
): { lat: number; lon: number } | null {
  if (!latitude?.trim() || !longitude?.trim()) return null;
  const lat = Number(latitude);
  const lon = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return null;
  // A swapped US pair puts the longitude in `lat`, so both fields get the wider range here.
  return Math.abs(lat) <= 180 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

const EFFORTS: ReadonlyMap<string, TourEffort> = new Map([
  ['easy', 'easy'],
  ['moderately easy', 'easy'],
  ['moderate', 'moderate'],
  ['moderately difficult', 'strenuous'],
  ['moderately strenuous', 'strenuous'],
  ['difficult', 'strenuous'],
  ['strenuous', 'strenuous'],
  ['very strenuous', 'strenuous'],
]);

/** A tour's Physical Effort in three grades. */
export function parseEffort(raw: string | undefined): TourEffort | null {
  return EFFORTS.get(fold(raw) ?? '') ?? null;
}

/** A tour's length; 0 and 1 are placeholders. */
export function parseDurationMinutes(raw: string | undefined): number | null {
  const minutes = wholeNumber(raw) ?? 0;
  return minutes > 1 ? minutes : null;
}

/** A tour's Num of Steps; 0 is a placeholder, used on cave crawls and mountain hikes alike. */
export function parseSteps(raw: string | undefined): number | null {
  return wholeNumber(raw) || null;
}

/** A tour's Distance (miles). A published 0 is kept. */
export function parseMiles(raw: string | undefined): number | null {
  const text = raw?.trim();
  return text && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) ? Number(text) : null;
}

/** The export's `true`/`false` columns. */
export function parseFlag(raw: string | undefined): boolean {
  return raw?.trim().toLowerCase() === 'true';
}

/** The export's `YYYY-MM-DD` date columns. */
export function parseDate(raw: string | undefined): string | null {
  const text = raw?.trim();
  return text && /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null;
}

/** Consumer mail providers whose addresses belong to a person rather than an office. */
const CONSUMER_MAIL_DOMAINS: ReadonlySet<string> = new Set(
  'aim.com aol.com att.net bellsouth.net centurylink.net charter.net comcast.net cox.net duck.com earthlink.net embarqmail.com fastmail.com frontier.com frontiernet.net gmail.com gmail.org gmx.com gmx.net googlemail.com hotmail.com hughes.net icloud.com juno.com live.com mac.com mail.com me.com mindspring.com msn.com netscape.net netzero.com netzero.net optonline.net outlook.com pm.me proton.me protonmail.com q.com roadrunner.com rocketmail.com sbcglobal.net snet.net suddenlink.net swbell.net tds.net verizon.net wildblue.net windstream.net yahoo.com ymail.com zoho.com'.split(
    ' ',
  ),
);

/** A published contact address: usable, withheld as personal, or absent. */
export interface ContactEmail {
  email: string | null;
  withheld: boolean;
}

/**
 * Reads an email field. A consumer provider's address is dropped before it is
 * stored. A field holding several addresses, a URL, or `N/A` yields none.
 */
export function parseEmail(raw: string | undefined): ContactEmail {
  // Only the first of several dots starts a match, so a run of them is read once.
  const text = raw?.trim().replace(/(?<!\.)\.+$/, '') ?? '';
  const match = /^[^\s@,;<>]+@([^\s@,;<>]+\.[a-z]{2,})$/i.exec(text);
  if (!match) return { email: null, withheld: false };
  const domain = (match[1] as string).toLowerCase();
  const personal = CONSUMER_MAIL_DOMAINS.has(domain) || domain.startsWith('yahoo.');
  return personal ? { email: null, withheld: true } : { email: text, withheld: false };
}

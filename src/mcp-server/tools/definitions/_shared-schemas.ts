/**
 * @fileoverview Inputs and output fields the tools share. Blank text means unset
 * in every optional input, numbers, switches, and objects included, and so does
 * an empty list, because form clients send them for untouched fields.
 * @module mcp-server/tools/definitions/_shared-schemas
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '@/config/server-config.js';
import {
  DRIVEWAY_ENTRIES,
  FACILITY_KINDS,
  SITE_TYPES,
  WATER_PROXIMITIES,
} from '@/services/directory/types.js';
import { RIG_TYPES, type Rig } from '@/services/query/fit.js';
import { HOOKUPS, type SiteCriteria } from '@/services/query/site-filters.js';
import { blankAsUnset, wholeNumber, wrongType } from './_page-limit.js';

// ── Building blocks ─────────────────────────────────────────────────────

/**
 * Characters of text an input takes. The longest name in the directory has 153.
 * Each word is searched for and each unknown name compared with every known one,
 * all on the event loop, so length is what bounds the time one call can hold it.
 */
const MAX_TEXT_LENGTH = 200;
/** Characters of an ID. RIDB's longest is a UUID, 36. */
const MAX_ID_LENGTH = 64;

/** Trims text and reads a blank as unset. */
const tidy = (value: unknown) => (typeof value === 'string' ? value.trim() || undefined : value);

/** `Tent Only` and `tent-only` as `tent_only`. */
const foldChoice = (value: unknown) => {
  const text = tidy(value);
  return typeof text === 'string' ? text.toLowerCase().replace(/[\s-]+/g, '_') : text;
};

/**
 * A list with blanks and repeats dropped. A lone value counts as a list of one;
 * text that opens a JSON array is left for the framework to parse.
 */
const tidyList = (value: unknown, tidyItem: (item: unknown) => unknown) => {
  if (value === undefined || (typeof value === 'string' && value.trim().startsWith('['))) {
    return value;
  }
  const items = Array.isArray(value) ? value : [value];
  return [...new Set(items.map(tidyItem).filter((item) => item !== undefined))];
};

/** IDs are text, but a model often sends an all-digit one as a number. */
const tidyId = (value: unknown) => (Number.isSafeInteger(value) ? String(value) : tidy(value));

/** Optional text. */
export const optionalText = (description: string) =>
  z.preprocess(tidy, z.string().max(MAX_TEXT_LENGTH).optional()).describe(description);

/** The five full-text finders share state alternatives and word matching. */
export const placeQuery = (fields: string) =>
  optionalText(
    `${fields} All search terms must match. A state name or trailing uppercase code can match the record's state. Use state for a strict filter. In longer queries IN remains a stop word.`,
  );

/** Both finders use the same facility index, including terms contributed by individual sites. */
export const facilityQuery = placeQuery(
  'Words from the name, keywords, area, city, kind, description, tour or permit entry names, permit zones, distinctive site and loop names, or site amenities. An amenity can belong to a different site than the one matching your filters.',
);

/** An optional record ID. */
export const optionalId = (description: string) =>
  z.preprocess(tidyId, z.string().max(MAX_ID_LENGTH).optional()).describe(description);

/**
 * At least `min` record IDs, counted once blanks and repeats are gone. With a
 * `min` of 0 the list is optional, and none means unset. One call reads `max` of
 * them: {@link applyIdCap} sets the rest aside, unless RECREATION_CLAMP_LIMITS is
 * off and the schema refuses them. Tools return it from a getter on their input
 * shape, as they do `limitSchema`.
 *
 * @param description - Has to name the most one call reads.
 */
export function idList(min: number, max: number, description: string) {
  const ids = z.array(z.string().max(MAX_ID_LENGTH));
  const { clampLimits } = getServerConfig();
  const capped = clampLimits ? ids : ids.max(max);
  return z
    .preprocess((value) => tidyList(value, tidyId), min > 0 ? capped.min(min) : capped.default([]))
    .describe(
      clampLimits ? `${description} The rest of a longer list is named, not read.` : description,
    );
}

/**
 * The IDs one call reads, the ones it leaves, and what to say about those.
 *
 * @param input - The input's name, as the notice repeats it.
 */
export function applyIdCap(
  ctx: Context,
  input: string,
  ids: string[],
  max: number,
): { ids: string[]; notices: string[]; unread: string[] } {
  const unread = ids.slice(max);
  if (unread.length === 0) return { ids, notices: [], unread };
  ctx.log.info('Cut a list of IDs.', { input, requested: ids.length, applied: max });
  const [read, asked] = [max, ids.length].map((count) => count.toLocaleString('en-US'));
  const others = unread.length === 1 ? 'one' : unread.length.toLocaleString('en-US');
  return {
    ids: ids.slice(0, max),
    notices: [
      `The first ${read} of ${asked} ${input} were read. Pass the other ${others} in another call: ${unread.join(', ')}.`,
    ],
    unread,
  };
}

/** For a tool's output: the IDs {@link applyIdCap} left. */
export const unreadIds = (input: string) =>
  z
    .array(z.string())
    .optional()
    .describe(
      `The ${input} this call didn't read, to pass in another one. Absent when it read them all.`,
    );

const tidyNumber = (value: unknown) => {
  const text = tidy(value);
  return typeof text === 'string' && /^\d+$/.test(text) ? Number(text) : text;
};

/** Any number of calendar months, 1 to 12; none means unset. */
export const monthList = (description: string) =>
  z
    .preprocess((value) => tidyList(value, tidyNumber), z.array(z.int().min(1).max(12)).default([]))
    .describe(description);

/** Any number of choices; none means unset. */
export const choiceList = <const T extends readonly [string, ...string[]]>(
  values: T,
  description: string,
) =>
  z
    .preprocess((value) => tidyList(value, foldChoice), z.array(z.enum(values)).default([]))
    .describe(description);

/** One choice, with a default. */
export const choice = <const T extends readonly [string, ...string[]]>(
  values: T,
  defaultValue: NoInfer<T[number]>,
  description: string,
) => z.preprocess(foldChoice, z.enum(values).default(defaultValue as never)).describe(description);

/** One choice that has to be made. */
export const requiredChoice = <const T extends readonly [string, ...string[]]>(
  values: T,
  description: string,
) => z.preprocess(foldChoice, z.enum(values)).describe(description);

const NOT_A_SWITCH = 'Must be true or false.';

/** A yes or no the caller may leave open. */
export const optionalFlag = (description: string) =>
  blankAsUnset(z.boolean(NOT_A_SWITCH).optional()).describe(description);

/** A switch that is off unless the caller turns it on. */
export const offByDefault = (description: string) =>
  blankAsUnset(z.boolean(NOT_A_SWITCH).default(false)).describe(description);

/** An object without its blank members; undefined when nothing is left, as for an untouched part of a form. */
const tidyObject = (value: unknown) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return tidy(value);
  const filled = Object.entries(value).filter(([, member]) => tidy(member) !== undefined);
  return filled.length > 0 ? Object.fromEntries(filled) : undefined;
};

// ── Place filters ───────────────────────────────────────────────────────

export const nearSchema = z
  .preprocess(
    tidyObject,
    z
      .strictObject(
        {
          latitude: z.number().min(-90).max(90).describe('Decimal degrees north.'),
          longitude: z
            .number()
            .min(-180)
            .max(180)
            .describe('Decimal degrees east; negative in the US.'),
          radius_miles: z
            .number()
            .positive()
            .default(50)
            .describe('Straight-line distance in miles. Default 50.'),
        },
        wrongType(
          'Send an object of coordinates, such as {"latitude": 35.2, "longitude": -111.65}. Geocode a place name first.',
        ),
      )
      .optional(),
  )
  .describe(
    'Only records within a distance of a point, nearest first. Geocode a place name first.',
  );

export const stateSchema = optionalText('State or territory, as a two-letter code or a name.');

export const agencySchema = optionalText(
  'Managing agency, as an abbreviation or a name: FS, NPS, USACE, BLM, FWS, BOR.',
);

export const areaIdSchema = optionalId(
  'Only records in this forest, park, or project: an area_id from recreation_find_areas or any row.',
);

export const activitySchema = optionalText(
  'Activity from recreation_list_reference. An ID selects one activity. A full name matches every ID with that name, ignoring case, punctuation and spacing.',
);

export const includeUnlistedSchema = offByDefault(
  'Also return reservable records without a Recreation.gov page today: mostly retired ones, some out of season.',
);

// ── Site filters ────────────────────────────────────────────────────────

const rigSchema = z
  .preprocess(
    tidyObject,
    z
      .strictObject(
        {
          type: requiredChoice(
            RIG_TYPES,
            'What the camper sleeps in. For "RV" or "camper", ask which of these it is: a trailer passed as motorhome skips the tow-vehicle check.',
          ),
          length_ft: z
            .number()
            .positive()
            .optional()
            .describe(
              'Feet. trailer, fifth_wheel, popup: the towed unit alone, hitch included, tow vehicle excluded. motorhome, van: the vehicle itself, towed car excluded. truck_camper: the truck with the camper on it, not the camper box. tent: optional, its longest side. Required for every type except tent.',
            ),
          combined_length_ft: z
            .number()
            .positive()
            .optional()
            .describe(
              'Whole length with the tow vehicle or towed car attached. Pass it to require that everything fits hitched. Without it only the rig is checked, and where a site publishes just one maximum for the whole vehicle, a towed rig matches only with 25 ft to spare.',
            ),
        },
        wrongType('Send an object, such as {"type": "trailer", "length_ft": 30}.'),
      )
      .optional(),
  )
  .describe(
    'Only sites whose published limits admit this rig. A tent longer than both sides of a published pad has an unknown fit unless already ruled out.',
  );

/** The filters on individual sites, for both campground tools. `usage` is each tool's own. */
export const siteFilterInputs = {
  rig: rigSchema,
  hookups: choiceList(HOOKUPS, 'Hookups the site must have. Every one listed is required.'),
  min_amps: blankAsUnset(z.literal([15, 20, 30, 50]).optional()).describe(
    'Lowest acceptable amperage at the site. Implies electric.',
  ),
  site_types: choiceList(
    SITE_TYPES,
    'Kinds of site as RIDB files them; any one listed is enough. standard is the ordinary campsite that RVs and trailers use; rv is a small set filed as RV-only. To fit a rig, pass rig (and hookups) and leave this out.',
  ),
  driveway_entry: choiceList(
    DRIVEWAY_ENTRIES,
    'How a vehicle gets into the site; any one listed is enough. Pass pull_through for a towed rig that should drive in and out without backing.',
  ),
  water_proximity: choiceList(
    WATER_PROXIMITIES,
    'Water the site itself is on, or island for a site on an island; any one listed is enough. List them all for a site on any water. Few sites state it, and a campground beside a lake can have none that do.',
  ),
  min_people: blankAsUnset(wholeNumber(1).optional()).describe(
    "Capacity floor only: the site's published maximum is at least this, whatever minimum the site requires. For a group of people, use party_size.",
  ),
  party_size: blankAsUnset(wholeNumber(1).optional()).describe(
    'Use this for a group of people: the site must take all of them and allow a group that small.',
  ),
  accessible: optionalFlag(
    'true: sites marked accessible. false: sites not marked, which says nothing about access.',
  ),
  pets_allowed: optionalFlag(
    'true: sites that say pets are allowed. false: sites that say they are not.',
  ),
};

export const SITE_USAGES = ['overnight', 'day', 'any'] as const;

/**
 * The rig as the fit rule takes it.
 *
 * @throws {McpError} `rig_length_missing` or `combined_length_too_short`, which
 *   the tool declares with `thrownBy: 'service'`.
 */
export function toRig(rig: z.output<typeof rigSchema>): Rig | undefined {
  if (!rig) return;
  const { combined_length_ft: combinedFt, length_ft: lengthFt, type } = rig;
  // Nothing is hitched to a tent, so a combined length says nothing about one.
  if (type === 'tent') return { type, ...(lengthFt !== undefined && { lengthFt }) };
  if (lengthFt === undefined) {
    throw validationError(`rig.type ${type} needs rig.length_ft.`, {
      reason: 'rig_length_missing',
    });
  }
  if (combinedFt !== undefined && combinedFt < lengthFt) {
    throw validationError(
      `rig.combined_length_ft (${combinedFt}) is shorter than rig.length_ft (${lengthFt}).`,
      { reason: 'combined_length_too_short' },
    );
  }
  return { type, lengthFt, ...(combinedFt !== undefined && { combinedFt }) };
}

/** The parsed inputs of {@link siteFilterInputs} and `usage`, as the site filters take them. */
export function toSiteCriteria(input: {
  accessible?: boolean | undefined;
  driveway_entry: SiteCriteria['drivewayEntries'];
  hookups: SiteCriteria['hookups'];
  min_amps?: number | undefined;
  min_people?: number | undefined;
  party_size?: number | undefined;
  pets_allowed?: boolean | undefined;
  rig?: z.output<typeof rigSchema>;
  site_types: SiteCriteria['siteTypes'];
  usage: SiteCriteria['usage'];
  water_proximity: SiteCriteria['waterProximities'];
}): SiteCriteria {
  return {
    rig: toRig(input.rig),
    hookups: input.hookups,
    minAmps: input.min_amps,
    siteTypes: input.site_types,
    drivewayEntries: input.driveway_entry,
    waterProximities: input.water_proximity,
    minPeople: input.min_people,
    partySize: input.party_size,
    accessible: input.accessible,
    petsAllowed: input.pets_allowed,
    usage: input.usage,
  };
}

// ── Output ──────────────────────────────────────────────────────────────

export const stateSourceSchema = z
  .enum(['coordinates', 'address', 'parent_area'])
  .optional()
  .describe(
    'What states come from: the point, a published address, or the parent area. Absent when unknown.',
  );

/** The fields of `FacilityFields`, for every tool that returns facility rows. */
export const facilityOutput = {
  facility_id: z.string().describe('Facility ID, for the other tools.'),
  name: z.string().describe('Name as published.'),
  agency: z.string().optional().describe('Abbreviation of the managing agency.'),
  area: z
    .object({
      area_id: z
        .string()
        .describe('Area ID, a filter on the campground, facility, and tour finders.'),
      name: z.string().describe('Area name.'),
    })
    .optional()
    .describe('The forest, park, or project it belongs to.'),
  states: z.array(z.string()).describe('Two-letter codes. Empty when unknown.'),
  state_source: stateSourceSchema,
  latitude: z.number().optional().describe('Decimal degrees north.'),
  longitude: z.number().optional().describe('Decimal degrees east.'),
  coordinates_source: z
    .enum(['sites', 'corrected'])
    .optional()
    .describe(
      "Set when the published point wasn't usable: the mean of its sites, or a repaired pair.",
    ),
  distance_miles: z.number().optional().describe('Straight-line distance from near.'),
  reservable: z.boolean().describe('Whether Recreation.gov takes reservations for it.'),
  listed: z
    .boolean()
    .optional()
    .describe('Whether it has a Recreation.gov page. Absent while that is unknown.'),
  booking_url: z
    .string()
    .optional()
    .describe('Page where a person checks dates. Absent when it has none.'),
  bookings_fy: z
    .number()
    .optional()
    .describe(
      'Bookings in the fiscal year bookings_fiscal_year names, lottery applications excluded. Absent when none are on record.',
    ),
};

/** The fields of `TypedFacilityFields`, for the tools that return facilities of every kind. */
export const typedFacilityOutput = {
  ...facilityOutput,
  kind: z.enum(FACILITY_KINDS).describe('What it is, as the kinds filter names it.'),
  raw_type: z
    .string()
    .describe(
      "RIDB's type name, or Vehicle Permit for a facility supplied by the reservation archive.",
    ),
  entry_count: z
    .number()
    .describe('Entry points RIDB publishes under it, for recreation_find_permit_entries.'),
  tour_count: z
    .number()
    .describe(
      'Tours recorded by RIDB, including unlisted ones. recreation_find_tours separately lists pages without records.',
    ),
};

/** RIDB dates the record as a whole, including bulk changes. */
export const lastUpdatedSchema = z
  .string()
  .optional()
  .describe(
    "RIDB's date for the record, YYYY-MM-DD. Most records share one bulk date, so it doesn't show how fresh the text is.",
  );

/** The fields a contact section adds to a facility or an area. */
export const contactOutput = {
  phone: z.string().optional().describe('Phone number.'),
  email: z.string().optional().describe('Email address of an office.'),
  email_withheld: z
    .boolean()
    .optional()
    .describe("true when the published address is on a personal mail provider, so it isn't shown."),
  addresses: z
    .array(
      z
        .object({
          type: z.string().describe('Physical, Mailing, or Default, which can be an office.'),
          street: z.string().optional().describe('Street and building.'),
          city: z.string().optional().describe('City.'),
          state: z.string().optional().describe('Two-letter code.'),
          postal_code: z.string().optional().describe('ZIP code.'),
          country: z.string().optional().describe('Country as published.'),
        })
        .describe('One address.'),
    )
    .optional()
    .describe('Published addresses. Empty when there are none; absent when not asked for.'),
};

export const activitiesOutput = z
  .array(
    z
      .object({
        activity_id: z.string().describe('Activity ID, accepted by the activity filter.'),
        name: z.string().describe('Activity name.'),
      })
      .describe('One activity.'),
  )
  .optional()
  .describe('Activities it is tagged with. Empty when there are none; absent when not asked for.');

export const linksOutput = z
  .array(
    z
      .object({
        title: z.string().optional().describe('Link text as published.'),
        url: z.string().describe('Address. Some are old and may not answer.'),
        type: z.string().optional().describe('Kind of link, such as Official Web Site or Map.'),
      })
      .describe('One link.'),
  )
  .optional()
  .describe('Published links. Empty when there are none; absent when not asked for.');

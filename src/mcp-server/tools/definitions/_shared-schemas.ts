/**
 * @fileoverview Inputs and output fields the tools share. Blank text and empty
 * lists mean unset, because form clients send them for untouched fields.
 * @module mcp-server/tools/definitions/_shared-schemas
 */

import { z } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { FACILITY_KINDS, SITE_TYPES } from '@/services/directory/types.js';
import { RIG_TYPES, type Rig } from '@/services/query/fit.js';
import { HOOKUPS, type SiteCriteria } from '@/services/query/site-filters.js';
import { wholeNumber } from './_page-limit.js';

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

/** An optional record ID. */
export const optionalId = (description: string) =>
  z.preprocess(tidyId, z.string().max(MAX_ID_LENGTH).optional()).describe(description);

/**
 * Between `min` and `max` record IDs, counted once blanks and repeats are gone.
 * With a `min` of 0 the list is optional, and none means unset.
 */
export const idList = (min: number, max: number, description: string) => {
  const ids = z.array(z.string().max(MAX_ID_LENGTH)).max(max);
  return z
    .preprocess((value) => tidyList(value, tidyId), min > 0 ? ids.min(min) : ids.default([]))
    .describe(description);
};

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

// ── Place filters ───────────────────────────────────────────────────────

export const nearSchema = z
  .strictObject({
    latitude: z.number().min(-90).max(90).describe('Decimal degrees north.'),
    longitude: z.number().min(-180).max(180).describe('Decimal degrees east; negative in the US.'),
    radius_miles: z
      .number()
      .positive()
      .default(50)
      .describe('Straight-line distance in miles. Default 50.'),
  })
  .optional()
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
  'Only places tagged with this activity, as a name or ID from recreation_list_reference.',
);

export const includeUnlistedSchema = z
  .boolean()
  .default(false)
  .describe(
    'Also return reservable records without a Recreation.gov page today: mostly retired ones, some out of season.',
  );

// ── Site filters ────────────────────────────────────────────────────────

const rigSchema = z
  .strictObject({
    type: z
      .preprocess(foldChoice, z.enum(RIG_TYPES))
      .describe(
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
  })
  .optional()
  .describe('Only sites whose published limits admit this rig.');

/** The filters on individual sites, for both campground tools. `usage` is each tool's own. */
export const siteFilterInputs = {
  rig: rigSchema,
  hookups: choiceList(HOOKUPS, 'Hookups the site must have. Every one listed is required.'),
  min_amps: z
    .literal([15, 20, 30, 50])
    .optional()
    .describe('Lowest acceptable amperage at the site. Implies electric.'),
  site_types: choiceList(
    SITE_TYPES,
    'Kinds of site as RIDB files them; any one listed is enough. standard is the ordinary campsite that RVs and trailers use; rv is a small set filed as RV-only. To fit a rig, pass rig (and hookups) and leave this out.',
  ),
  min_people: wholeNumber(1)
    .optional()
    .describe("Group size: the site's published maximum is at least this."),
  accessible: z
    .boolean()
    .optional()
    .describe(
      'true: sites marked accessible. false: sites not marked, which says nothing about access.',
    ),
  pets_allowed: z
    .boolean()
    .optional()
    .describe('true: sites that say pets are allowed. false: sites that say they are not.'),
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
  if (combinedFt !== undefined && lengthFt !== undefined && combinedFt < lengthFt) {
    throw validationError(
      `rig.combined_length_ft (${combinedFt}) is shorter than rig.length_ft (${lengthFt}).`,
      { reason: 'combined_length_too_short' },
    );
  }
  if (type === 'tent') return { type, ...(lengthFt !== undefined && { lengthFt }) };
  if (lengthFt === undefined) {
    throw validationError(`rig.type ${type} needs rig.length_ft.`, {
      reason: 'rig_length_missing',
    });
  }
  return { type, lengthFt, ...(combinedFt !== undefined && { combinedFt }) };
}

/** The parsed inputs of {@link siteFilterInputs} and `usage`, as the site filters take them. */
export function toSiteCriteria(input: {
  accessible?: boolean | undefined;
  hookups: SiteCriteria['hookups'];
  min_amps?: number | undefined;
  min_people?: number | undefined;
  pets_allowed?: boolean | undefined;
  rig?: z.output<typeof rigSchema>;
  site_types: SiteCriteria['siteTypes'];
  usage: SiteCriteria['usage'];
}): SiteCriteria {
  return {
    rig: toRig(input.rig),
    hookups: input.hookups,
    minAmps: input.min_amps,
    siteTypes: input.site_types,
    minPeople: input.min_people,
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
  raw_type: z.string().describe("RIDB's own type name."),
  entry_count: z
    .number()
    .describe('Entry points RIDB publishes under it, for recreation_find_permit_entries.'),
  tour_count: z
    .number()
    .describe('Tours recorded under it, unlisted ones included, for recreation_find_tours.'),
};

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

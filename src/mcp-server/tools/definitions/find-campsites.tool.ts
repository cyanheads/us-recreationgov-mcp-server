/**
 * @fileoverview Lists the individual sites of known campgrounds, or looks sites
 * up by ID, each with its limits and the reason for its fit verdict.
 * @module mcp-server/tools/definitions/find-campsites.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getDirectory } from '@/services/directory/directory-store.js';
import { DRIVEWAY_ENTRIES, SITE_TYPES, WATER_PROXIMITIES } from '@/services/directory/types.js';
import { findCampsites, SITE_DETAILS } from '@/services/query/campsite-query.js';
import { FITS } from '@/services/query/fit.js';
import {
  directoryEnrichment,
  directoryTrailer,
  enrichDirectory,
  finderEnrichment,
  finderTrailer,
} from './_enrichment.js';
import { applyLimit, limitSchema, nextOffsetSchema, offsetSchema } from './_page-limit.js';
import { facts, pageLine, pageLink, record, renderText } from './_render.js';
import {
  applyIdCap,
  choice,
  choiceList,
  idList,
  optionalText,
  SITE_USAGES,
  siteFilterInputs,
  toSiteCriteria,
  unreadIds,
} from './_shared-schemas.js';

const campsiteSchema = z
  .object({
    campsite_id: z.string().describe('Campsite ID.'),
    facility_id: z.string().describe('Campground it belongs to.'),
    name: z.string().describe('Site name or number.'),
    loop: z.string().optional().describe('Loop or section of the campground.'),
    site_type: z.enum(SITE_TYPES).describe('Kind of site, as the site_types filter names it.'),
    raw_type: z.string().describe("RIDB's own type string."),
    usage: z.enum(['overnight', 'day']).describe('Overnight or day use.'),
    fit: z
      .enum(FITS)
      .optional()
      .describe('With rig: yes, no, or unknown. unknown is unconfirmed, never a yes.'),
    fit_basis: z
      .string()
      .optional()
      .describe('With rig: the published number or rule that decided.'),
    max_vehicle_ft: z
      .number()
      .optional()
      .describe('Published maximum vehicle length in feet; it often counts the tow vehicle too.'),
    equipment_limit_ft: z
      .number()
      .optional()
      .describe(
        'Published limit in feet for the rig asked about. Absent when none is stated for it, as where a trailer is asked about and the site lists only RVs.',
      ),
    amps: z.array(z.number()).optional().describe('Amperages published for the site.'),
    electric: z.boolean().describe('Whether the site has electricity.'),
    water: z.boolean().optional().describe('Water hookup. Absent when not stated.'),
    sewer: z.boolean().optional().describe('Sewer hookup. Absent when not stated.'),
    max_people: z.number().optional().describe('Most people allowed.'),
    required_min_people: z.number().optional().describe('Fewest people the site requires.'),
    max_vehicles: z.number().optional().describe('Most vehicles allowed. 0 is a published value.'),
    driveway_ft: z.number().optional().describe('Driveway length in feet.'),
    driveway_entry: z
      .enum(DRIVEWAY_ENTRIES)
      .optional()
      .describe('How a vehicle enters the site. Absent when not stated.'),
    driveway_surface: z.enum(['paved', 'gravel', 'grass']).optional().describe('Driveway surface.'),
    overhead_clearance_ft: z.number().optional().describe('Clearance above the site in feet.'),
    shade: z.enum(['full', 'partial', 'yes', 'no']).optional().describe('Shade at the site.'),
    water_proximity: z
      .array(z.enum(WATER_PROXIMITIES))
      .optional()
      .describe(
        'Water the site is on, as the water_proximity filter names it. Absent when not stated.',
      ),
    accessible: z.boolean().describe('false means not marked accessible, never "not accessible".'),
    accessible_basis: z
      .enum(['attribute', 'flag_only'])
      .optional()
      .describe(
        'attribute: RIDB describes the access. flag_only: only a flag is set, a lead to confirm.',
      ),
    pets_allowed: z.boolean().optional().describe('Absent when not stated.'),
    latitude: z.number().optional().describe('Decimal degrees north.'),
    longitude: z.number().optional().describe('Decimal degrees east.'),
    booking_url: z.string().optional().describe('Page where a person checks dates for the site.'),
    attributes: z
      .record(z.string(), z.string())
      .optional()
      .describe('With include attributes: every published attribute, as written.'),
    equipment: z
      .array(
        z
          .object({
            name: z.string().describe("RIDB's name for the equipment."),
            max_length_ft: z.number().optional().describe('Its limit in feet, when stated.'),
          })
          .describe('One kind of equipment.'),
      )
      .optional()
      .describe('With include equipment: everything the site lists as allowed.'),
  })
  .describe('One site.');

/** The most campgrounds one call reads. */
const MAX_FACILITIES = 10;
/** The most sites one call reads by ID: as many as one page of results holds. */
const MAX_CAMPSITES = 500;

export const findCampsitesTool = tool('recreation_find_campsites', {
  title: 'Find campsites',
  description:
    "List the individual sites in up to 10 campgrounds that pass the same filters as recreation_find_campgrounds, or look up single sites by campsite_id, with each site's limits and the reason for its fit verdict. Facility IDs come from recreation_find_campgrounds.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({
    get facility_ids() {
      return idList(
        0,
        MAX_FACILITIES,
        `Up to ${MAX_FACILITIES} facility IDs, from recreation_find_campgrounds. Needed unless campsite_ids is given.`,
      );
    },
    get campsite_ids() {
      return idList(
        0,
        MAX_CAMPSITES,
        `Up to ${MAX_CAMPSITES} campsite IDs, to check single sites: from an earlier result, or the number that ends a recreation.gov/camping/campsites/ link. With facility_ids too, only the sites at those facilities.`,
      );
    },
    ...siteFilterInputs,
    usage: choice(
      SITE_USAGES,
      'any',
      'Overnight sites, day-use sites such as picnic shelters, or both. Default any.',
    ),
    query: optionalText(
      'Whole words from the site name or loop, case-insensitive and in any order. Site 12 finds 012, not A12. A12 also finds A-012 and A 12. Loop A 005 means site 5 in loop A. Use loop for an exact loop name.',
    ),
    loop: optionalText(
      'Only sites in this loop, by its whole name in any case, as a row or a notice prints it.',
    ),
    fits: choiceList(
      FITS,
      'With rig, the verdicts to return. Default yes and unknown, or all three with campsite_ids; pass no to see why sites were ruled out.',
    ),
    include: choiceList(
      SITE_DETAILS,
      'Extra detail for each site: every raw attribute, or the full equipment list.',
    ),
    get limit() {
      return limitSchema();
    },
    offset: offsetSchema,
  }),
  output: z.object({
    campsites: z
      .array(campsiteSchema)
      .describe('Sites by facility in the order asked, then by fit, loop, and name.'),
    per_facility: z
      .array(
        z
          .object({
            facility_id: z.string().describe('Facility ID.'),
            found: z.boolean().describe('Whether the directory has this facility.'),
            name: z.string().optional().describe('Name as published.'),
            listed: z
              .boolean()
              .optional()
              .describe(
                'Whether it has a Recreation.gov page today; false is mostly a campground that takes no reservations, which can still be open. Absent while that is unknown.',
              ),
            site_count: z.number().describe('Public sites of the requested usage.'),
            matching: z
              .number()
              .describe(
                'Sites that pass every filter, campsite_ids included, with a fit of yes when rig is given.',
              ),
            unknown_fit: z
              .number()
              .describe("Sites that pass every filter but whose fit isn't settled."),
          })
          .describe('One facility.'),
      )
      .describe(
        'One entry per ID read from facility_ids, or without it, per facility the sites read from campsite_ids are at.',
      ),
    total: z.number().describe('Sites that match, across all pages.'),
    next_offset: nextOffsetSchema,
    unread_facility_ids: unreadIds('facility_ids'),
    unread_campsite_ids: unreadIds('campsite_ids'),
  }),
  enrichment: { ...directoryEnrichment, applied_filters: finderEnrichment.applied_filters },
  enrichmentTrailer: { ...directoryTrailer, applied_filters: finderTrailer.applied_filters },
  errors: [
    {
      reason: 'scope_missing',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Neither facility_ids nor campsite_ids is given.',
      recovery:
        "Pass a campground's facility_ids from recreation_find_campgrounds, or the campsite_ids of single sites.",
    },
    {
      reason: 'rig_length_missing',
      code: JsonRpcErrorCode.ValidationError,
      when: 'rig is not a tent and has no length_ft.',
      recovery:
        'Ask how long the rig is, then repeat the call with rig.length_ft. Only a tent needs no length.',
      thrownBy: 'service',
    },
    {
      reason: 'combined_length_too_short',
      code: JsonRpcErrorCode.ValidationError,
      when: 'rig.combined_length_ft is below rig.length_ft.',
      recovery:
        'Pass combined_length_ft as the hitched total, at least as long as rig.length_ft, or leave it out.',
      thrownBy: 'service',
    },
    {
      reason: 'directory_not_ready',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The first build is running.',
      retryable: true,
      recovery:
        'The directory is being built for the first time. Wait the seconds given in retryAfter, then repeat this same call.',
      thrownBy: 'service',
    },
    {
      reason: 'directory_build_failed',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The last build failed and no directory exists.',
      retryable: true,
      recovery:
        'The next build attempt starts at the time given in this error. Repeat the call after it; if it keeps failing, the operator should read the server log.',
      thrownBy: 'service',
    },
    {
      reason: 'directory_not_built',
      code: JsonRpcErrorCode.ConfigurationError,
      when: 'No directory exists and automatic building is off.',
      recovery:
        'The operator must run us-recreationgov-build, or set RECREATION_AUTO_BUILD=true and restart the server.',
      thrownBy: 'service',
    },
    {
      reason: 'directory_unwritable',
      code: JsonRpcErrorCode.ConfigurationError,
      when: "The mirror folder can't be written and holds no directory.",
      recovery:
        'The operator must set RECREATION_MIRROR_DIR to a writable folder and restart the server.',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    if (input.campsite_ids.length === 0 && input.facility_ids.length === 0) {
      throw ctx.fail('scope_missing', 'Neither facility_ids nor campsite_ids was given.');
    }
    const sites = toSiteCriteria(input);
    const { limit, notices } = applyLimit(ctx, input.limit);
    const facilities = applyIdCap(ctx, 'facility_ids', input.facility_ids, MAX_FACILITIES);
    const campsites = applyIdCap(ctx, 'campsite_ids', input.campsite_ids, MAX_CAMPSITES);
    using directory = await getDirectory(ctx.signal);
    const page = findCampsites(directory, {
      campsiteIds: campsites.ids,
      unreadCampsiteIds: campsites.unread,
      facilityIds: facilities.ids,
      unreadFacilityIds: facilities.unread,
      loop: input.loop,
      query: input.query,
      fits: input.fits.length > 0 ? input.fits : undefined,
      include: input.include,
      limit,
      offset: input.offset,
      sites,
    });
    ctx.enrich({ applied_filters: page.applied });
    enrichDirectory(ctx, directory, [
      ...page.notices,
      ...facilities.notices,
      ...campsites.notices,
      ...notices,
    ]);
    return {
      campsites: page.campsites,
      per_facility: page.facilities,
      total: page.total,
      ...(page.nextOffset !== undefined && { next_offset: page.nextOffset }),
      ...(facilities.unread.length > 0 && { unread_facility_ids: facilities.unread }),
      ...(campsites.unread.length > 0 && { unread_campsite_ids: campsites.unread }),
    };
  },

  format: (result) => {
    const summary = [
      pageLine(result.campsites.length, result.total, result.next_offset),
      facts(
        ['Unread facility IDs', result.unread_facility_ids],
        ['Unread campsite IDs', result.unread_campsite_ids],
      ),
    ]
      .filter(Boolean)
      .join('  \n');
    const facilities = result.per_facility.map(
      (facility) =>
        `- ${facts(
          ['Facility ID', facility.facility_id],
          ['Name', facility.name],
          ['Found', facility.found],
          ['Listed', facility.listed],
          ['Sites', facility.site_count],
          ['Matching', facility.matching],
          ['Unknown fit', facility.unknown_fit],
        )}`,
    );
    const rows = result.campsites.map((site) => record(site.name, siteLines(site)));
    return [
      {
        type: 'text',
        text: [
          '## Campsites',
          summary,
          ...(facilities.length > 0 ? [facilities.join('\n')] : []),
          ...rows,
        ].join('\n\n'),
      },
    ];
  },
});

function siteLines(site: z.output<typeof campsiteSchema>): string[] {
  const attributes = site.attributes && Object.entries(site.attributes);
  return [
    facts(
      ['Campsite ID', site.campsite_id],
      ['Facility ID', site.facility_id],
      ['Loop', site.loop],
      ['Type', site.site_type],
      ['RIDB type', site.raw_type],
      ['Usage', site.usage],
    ),
    facts(['Fit', site.fit], ['Basis', site.fit_basis]),
    facts(
      ['Maximum vehicle (ft)', site.max_vehicle_ft],
      ['Limit for this rig (ft)', site.equipment_limit_ft],
      ['Driveway (ft)', site.driveway_ft],
      ['Entry', site.driveway_entry],
      ['Surface', site.driveway_surface],
      ['Overhead clearance (ft)', site.overhead_clearance_ft],
    ),
    facts(
      ['Electric', site.electric],
      ['Amps', site.amps],
      ['Water', site.water],
      ['Sewer', site.sewer],
      ['Most people', site.max_people],
      ['Fewest people required', site.required_min_people],
      ['Most vehicles', site.max_vehicles],
      ['Shade', site.shade],
      ['Proximity to water', site.water_proximity],
      ['Pets allowed', site.pets_allowed],
    ),
    facts(
      ['Marked accessible', site.accessible],
      ['Accessible basis', site.accessible_basis],
      ['Latitude', site.latitude],
      ['Longitude', site.longitude],
      ['Booking page', pageLink(site.booking_url)],
    ),
    site.equipment
      ? `**Equipment:** ${renderText(
          site.equipment
            .map(({ name, max_length_ft: max }) =>
              max === undefined ? name : `${name} (${max} ft)`,
            )
            .join('; ') || 'none listed',
        )}`
      : '',
    attributes
      ? `**Attributes:** ${renderText(attributes.map(([name, value]) => `${name}: ${value}`).join('; ') || 'none')}`
      : '',
  ];
}

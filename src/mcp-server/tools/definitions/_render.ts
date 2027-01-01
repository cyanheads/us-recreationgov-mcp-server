/**
 * @fileoverview Markdown for `content[]`. Upstream text is escaped here and
 * nowhere else, so `structuredContent` carries it as published.
 * @module mcp-server/tools/definitions/_render
 */

import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import type { FacilityFields } from '@/services/query/facility-fields.js';
import type { TypedFacilityFields } from '@/services/query/facility-query.js';
import type { AppliedFilters } from '@/services/query/filters.js';

/** Text as it was written, whatever Markdown it resembles. */
export const renderText = (text: string) => escapeMarkdownInline(text);

/** Markdown that is already safe: a link, or text converted when the directory was built. */
export interface Markdown {
  markdown: string;
}

type FactValue = boolean | number | string | Markdown | readonly (number | string)[] | undefined;

function renderValue(value: Exclude<FactValue, undefined>): string {
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return renderText(value);
  if ('markdown' in value) return value.markdown;
  return renderText(value.join(', '));
}

/**
 * One line of `**Label:** value` pairs. A pair without a value is left out, as
 * the field is from the result.
 */
export function facts(...pairs: readonly (readonly [label: string, value: FactValue])[]): string {
  return pairs
    .flatMap(([label, value]) =>
      value === undefined ? [] : [`**${label}:** ${renderValue(value)}`],
    )
    .join(' · ');
}

export const link = (label: string, url: string): Markdown => ({
  markdown: markdownLink(label, url),
});

/** A page's address as its own link text, or nothing when the record has none. */
export const pageLink = (url: string | undefined): Markdown | undefined =>
  url === undefined ? undefined : link(url, url);

/** A record: its name as a heading, then one paragraph line per group of facts. */
export function record(name: string, lines: readonly string[]): string {
  // A heading ends at a line break, so one inside a name becomes a space.
  const heading = renderText(name.replace(/\s*[\r\n]+\s*/g, ' '));
  // A hard break keeps the groups apart when the Markdown is rendered.
  return [`### ${heading}`, '', lines.filter((line) => line !== '').join('  \n')].join('\n');
}

/**
 * A body of converted Markdown under its label, as a quotation. Agencies write
 * these, so a heading or a label inside one must not read as the server's own.
 */
export function body(label: string, markdown: string | undefined): string {
  if (markdown === undefined) return '';
  const quoted = markdown.split(/\r\n|[\r\n]/).map((line) => (line === '' ? '>' : `> ${line}`));
  return `**${label}**\n\n${quoted.join('\n')}\n`;
}

/** `FacilityFields` as a parsed result types it, where an absent field may read as undefined. */
type FacilityOutput = { [K in keyof FacilityFields]: FacilityFields[K] | undefined } & Pick<
  FacilityFields,
  'facility_id' | 'states'
>;

/** The lines of {@link FacilityFields}, for {@link record}. */
export function facilityLines(facility: FacilityOutput): string[] {
  const { area } = facility;
  return [
    facts(
      ['Facility ID', facility.facility_id],
      ['Agency', facility.agency],
      ['Area', area && { markdown: `${renderText(area.name)} (${renderText(area.area_id)})` }],
      ['States', facility.states.length > 0 ? facility.states : 'unknown'],
      ['State source', facility.state_source],
    ),
    facts(
      ['Distance (miles)', facility.distance_miles],
      ['Latitude', facility.latitude],
      ['Longitude', facility.longitude],
      ['Coordinates source', facility.coordinates_source],
    ),
    facts(
      ['Reservable', facility.reservable],
      ['Listed', facility.listed],
      ['Booking page', pageLink(facility.booking_url)],
      ['Bookings in the fiscal year', facility.bookings_fy],
    ),
  ];
}

/** `TypedFacilityFields` as a parsed result types it. */
type TypedFacilityOutput = FacilityOutput &
  Pick<TypedFacilityFields, 'entry_count' | 'kind' | 'raw_type' | 'tour_count'>;

/** The lines of {@link TypedFacilityFields}, for {@link record}. */
export const typedFacilityLines = (facility: TypedFacilityOutput): string[] => [
  facts(
    ['Kind', facility.kind],
    [
      facility.raw_type === 'Vehicle Permit' ? 'Reservation archive type' : 'RIDB type',
      facility.raw_type,
    ],
    ['Entry points', facility.entry_count],
    ['Tours', facility.tour_count],
  ),
  ...facilityLines(facility),
];

/** The sections a facility and an area share, as a parsed result types them. */
interface EntityDetails {
  accessibility?: string | undefined;
  activities?: readonly { activity_id: string; name: string }[] | undefined;
  addresses?:
    | readonly {
        city?: string | undefined;
        country?: string | undefined;
        postal_code?: string | undefined;
        state?: string | undefined;
        street?: string | undefined;
        type: string;
      }[]
    | undefined;
  description?: string | undefined;
  directions?: string | undefined;
  email?: string | undefined;
  email_withheld?: boolean | undefined;
  fees?: string | undefined;
  links?:
    | readonly { title?: string | undefined; type?: string | undefined; url: string }[]
    | undefined;
  phone?: string | undefined;
}

/** A section that was asked for and is empty says so; one that wasn't leaves no trace. */
const NONE = 'none published';

/** A list of rendered items under its label. */
function labelledList(label: string, items: readonly string[] | undefined): string {
  if (!items) return '';
  if (items.length === 0) return facts([label, NONE]);
  return `**${label}**\n\n${items.map((item) => `- ${item}`).join('\n')}`;
}

/** The sections of a facility or an area, one block each, for {@link blocks}. */
export const detailBlocks = (entity: EntityDetails): string[] => [
  body('Description', entity.description),
  body('Directions', entity.directions),
  body('Fees', entity.fees),
  body('Accessibility', entity.accessibility),
  facts(
    ['Phone', entity.phone],
    ['Email', entity.email],
    ['Email withheld', entity.email_withheld],
  ),
  labelledList(
    'Addresses',
    entity.addresses?.map(({ city, country, postal_code, state, street, type }) =>
      facts([
        renderText(type),
        [street, city, state, postal_code, country].filter((part) => part !== undefined),
      ]),
    ),
  ),
  facts([
    'Activities',
    entity.activities?.length === 0
      ? NONE
      : entity.activities?.map(({ activity_id, name }) => `${name} (${activity_id})`),
  ]),
  labelledList(
    'Links',
    entity.links?.map(({ title, type, url }) =>
      [link(title ?? url, url).markdown, ...(type ? [renderText(type)] : [])].join(' · '),
    ),
  ),
];

/** Blocks of Markdown with a blank line after each, empty ones dropped. */
export const blocks = (...parts: readonly string[]): string =>
  parts
    .map((part) => part.trimEnd())
    .filter((part) => part !== '')
    .join('\n\n');

const renderCell = (value: FactValue) => (value === undefined ? '–' : renderValue(value));

/** A table. A cell without a value shows a dash, as its field is absent from the result. */
export const table = (
  headers: readonly string[],
  rows: readonly (readonly FactValue[])[],
): string =>
  [headers, headers.map(() => '---'), ...rows.map((cells) => cells.map(renderCell))]
    .map((cells) => `| ${cells.join(' | ')} |`)
    .join('\n');

/** `Showing 25 of 318. Next offset: 25.` */
export function pageLine(shown: number, total: number, nextOffset: number | undefined): string {
  return facts(['Shown', shown], ['Total', total], ['Next offset', nextOffset]);
}

/** Counts by name: `standard 46, group 2`. */
export const renderCounts = (counts: Readonly<Record<string, number | undefined>>) =>
  Object.entries(counts)
    .map(([name, count]) => `${name} ${count}`)
    .join(', ');

/** The filters of a finder, as one line. */
export function renderAppliedFilters(filters: AppliedFilters): string {
  const parts = Object.entries(filters).map(([name, value]) => {
    const shown =
      typeof value === 'object' && !Array.isArray(value)
        ? Object.entries(value)
            .map(([key, part]) => `${key} ${part}`)
            .join(', ')
        : value;
    return `${name} = ${renderValue(shown)}`;
  });
  return `**Filters:** ${parts.join('; ') || 'none'}`;
}

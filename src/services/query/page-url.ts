/**
 * @fileoverview Where a record's Recreation.gov page is. A listed record uses
 * the sitemap's own path. While the page lists are incomplete the path is built
 * from the record's kind, and an unlisted record has none, since its page
 * answers 404.
 * @module services/query/page-url
 */

import type { Directory } from '@/services/directory/directory-store.js';
import type { FacilityKind, ListedKind } from '@/services/directory/types.js';

export const RECREATION_GOV = 'https://www.recreation.gov';

/** What a result says about a record's page. `listed` is absent while it is unknown. */
export interface RecordPage {
  listed?: boolean;
  url?: string;
}

/** Path segments of reservable facilities, by kind. */
const RESERVABLE_PATHS: Partial<Record<FacilityKind, string>> = {
  campground: 'camping/campgrounds',
  permit: 'permits',
  tree_permit: 'tree-permits',
  day_pass: 'activitypass',
  venue: 'venues',
  ticket: 'ticket/facility',
  timed_entry: 'timed-entry',
};

/** A facility, as far as its page depends on it. */
export interface PageFacility {
  id: string;
  kind: FacilityKind;
  reservable: boolean;
}

const urlOf = (...segments: string[]) =>
  [RECREATION_GOV, ...segments.map((segment) => encodeURI(segment))].join('/');

function pageOf(
  directory: Directory,
  kind: ListedKind,
  id: string,
  builtUrl: () => string,
): RecordPage {
  const listed = directory.listed(kind, id);
  switch (listed.state) {
    case 'listed':
      return { listed: true, url: `${RECREATION_GOV}${listed.path}` };
    case 'unlisted':
      return { listed: false };
    case 'unknown':
      return { url: builtUrl() };
    default:
      return listed satisfies never;
  }
}

export function facilityPage(
  directory: Directory,
  { id, kind, reservable }: PageFacility,
): RecordPage {
  return pageOf(directory, 'facility', id, () =>
    urlOf((reservable && RESERVABLE_PATHS[kind]) || 'camping/poi', id),
  );
}

/**
 * The page of a facility the export lacks, as it does a few vehicle permits
 * people still book. Without its kind no path can be built, so only a page list
 * that names it gives one.
 */
export function listedFacilityUrl(directory: Directory, id: string): string | undefined {
  const listed = directory.listed('facility', id);
  return listed.state === 'listed' ? `${RECREATION_GOV}${listed.path}` : undefined;
}

export function areaPage(directory: Directory, areaId: string): RecordPage {
  return pageOf(directory, 'area', areaId, () => urlOf('gateways', areaId));
}

/** A tour's page sits under its ticket or timed-entry facility. */
export function tourPage(
  directory: Directory,
  tourId: string,
  facility: Pick<PageFacility, 'id' | 'kind'>,
): RecordPage {
  const section = facility.kind === 'timed_entry' ? 'timed-entry' : 'ticket';
  return pageOf(directory, 'tour', tourId, () => urlOf(section, facility.id, 'ticket', tourId));
}

/** A campsite's page; undefined when its campground is known to have none. */
export function campsiteUrl(campsiteId: string, campground: RecordPage): string | undefined {
  return campground.listed === false ? undefined : urlOf('camping/campsites', campsiteId);
}

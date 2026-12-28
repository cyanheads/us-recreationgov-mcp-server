/**
 * @fileoverview The vocabularies other tools accept. Kinds, site types, and
 * equipment are fixed, so they answer before a directory exists.
 * @module services/query/reference-query
 */

import type { ReadHandle } from '@/services/directory/read-only-handle.js';
import { SITE_TYPE_MAP } from '@/services/directory/site-types.js';
import {
  type ActivityRow,
  type AgencyRow,
  type AttributeRow,
  EQUIPMENT,
  type EquipmentColumn,
  type FacilityKind,
  SITE_TYPES,
  type SiteType,
} from '@/services/directory/types.js';
import { AGENCY_ALIASES, activityKey, fold } from './filters.js';
import { joinNames } from './phrasing.js';

export interface ReferenceEntry {
  aliases?: string[];
  count?: number;
  description?: string;
  label?: string;
  value: string;
}

/** Fixed here, and read from the directory. */
type StaticTopic = 'equipment' | 'facility_kinds' | 'site_types';
type StoredTopic = 'activities' | 'agencies' | 'attributes';

const KINDS: Record<FacilityKind, string> = {
  campground: 'Campgrounds, cabins, lookouts, group sites, and day-use shelters with sites.',
  permit: 'Wilderness, river, and other permits, lotteries included.',
  timed_entry: 'Reservations to enter a place at a set time.',
  ticket: 'Tour desks; their tours are separate records.',
  day_pass: 'Activity and site passes.',
  tree_permit: 'Christmas tree cutting permits.',
  venue: 'Event venues.',
  visitor_center: 'Visitor centers.',
  other: 'Everything else, such as trailheads, picnic areas, and boat ramps, found by name.',
};

const SITE_KINDS: Record<SiteType, string> = {
  standard: 'A regular campsite.',
  tent_only: 'Tents only.',
  rv: 'One of the few sites filed as RV-only; most sites an RV can use are standard.',
  group: 'One site for a group.',
  equestrian: 'A site for camping with horses.',
  walk_in: 'Reached on foot.',
  boat_in: 'Reached by boat.',
  cabin: 'A cabin.',
  yurt: 'A yurt.',
  lookout: 'A fire lookout.',
  shelter: 'A shelter for sleeping.',
  mooring: 'A mooring or anchorage.',
  zone: 'An area to camp in rather than a marked site.',
  parking: 'A parking space.',
  day_use: 'A picnic site, group shelter, or ball field.',
  other: "A RIDB type this server doesn't know.",
};

const EQUIPMENT_NOTES: Record<EquipmentColumn, string> = {
  eq_tent: 'Read for rig.type tent.',
  eq_small_tent: 'Read for rig.type tent, up to 12 ft.',
  eq_large_tent: 'Read for rig.type tent. The backtick is part of the published name.',
  eq_rv: 'Read for motorhome, and for van and truck_camper where their own row is missing.',
  eq_rv_motorhome:
    'Read for motorhome, and for van and truck_camper where their own row is missing.',
  eq_trailer: 'Read for trailer, and for fifth_wheel and popup where their own row is missing.',
  eq_fifth_wheel: 'Read for rig.type fifth_wheel.',
  eq_pickup_camper: 'Read for rig.type truck_camper.',
  eq_pop_up: 'Read for rig.type popup.',
  eq_camper_van: 'Read for rig.type van.',
  eq_vehicle: 'Leaves van and truck_camper unknown where nothing closer is listed.',
  eq_car: 'Leaves van and truck_camper unknown where nothing closer is listed.',
  eq_boat: 'Not used by the fit rule.',
  eq_horse: 'Not used by the fit rule.',
  eq_hammock: 'Not used by the fit rule.',
};

function describeSiteType(type: SiteType): string {
  const mappings = [...SITE_TYPE_MAP];
  const own = mappings.filter(([, mapping]) => mapping.type === type).map(([name]) => name);
  const also = mappings.filter(([, mapping]) => mapping.also.includes(type)).map(([name]) => name);
  return [
    SITE_KINDS[type],
    ...(own.length > 0 ? [`RIDB types: ${own.join(', ')}.`] : []),
    ...(also.length > 0 ? [`The filter also matches ${joinNames(also)}.`] : []),
  ].join(' ');
}

export function readStaticTopic(topic: StaticTopic): ReferenceEntry[] {
  switch (topic) {
    case 'facility_kinds':
      return Object.entries(KINDS).map(([value, description]) => ({ value, description }));
    case 'site_types':
      return SITE_TYPES.map((value) => ({ value, description: describeSiteType(value) }));
    case 'equipment':
      return EQUIPMENT.map(({ column, name }) => ({
        value: name,
        description: EQUIPMENT_NOTES[column],
      }));
    default:
      return topic satisfies never;
  }
}

/** Counts are facilities and areas together, or campsites for `attributes`. */
export function readStoredTopic(handle: ReadHandle, topic: StoredTopic): ReferenceEntry[] {
  switch (topic) {
    case 'activities':
      return handle
        .prepare<ActivityRow>('SELECT * FROM activity ORDER BY name')
        .all()
        .map((row) => ({
          value: row.id,
          label: row.name,
          count: row.facility_count + row.area_count,
        }));
    case 'agencies':
      return handle
        .prepare<AgencyRow>('SELECT * FROM agency ORDER BY abbreviation COLLATE NOCASE')
        .all()
        .map(({ abbreviation, area_count, facility_count, name }) => {
          const aliases = [...AGENCY_ALIASES]
            .filter(([, target]) => target === abbreviation)
            .map(([alias]) => (alias.includes(' ') ? alias : alias.toUpperCase()));
          return {
            value: abbreviation,
            label: name,
            ...(aliases.length > 0 && { aliases }),
            count: facility_count + area_count,
          };
        });
    case 'attributes':
      return handle
        .prepare<AttributeRow>('SELECT * FROM attribute ORDER BY name COLLATE NOCASE')
        .all()
        .map(({ name, site_count }) => ({ value: name, count: site_count }));
    default:
      return topic satisfies never;
  }
}

/** The entries whose value, label, or aliases hold every word. */
export function filterEntries(
  entries: readonly ReferenceEntry[],
  text: string,
  topic: StaticTopic | StoredTopic,
): ReferenceEntry[] {
  const words = fold(text).split(' ');
  if (topic === 'activities') {
    // Prefer the digit after "class", but allow reordered words like "2 e-biking class".
    const classAt = words.findIndex((word) => word.endsWith('class'));
    const eBiking = words.includes('ebiking') || (words.includes('e') && words.includes('biking'));
    const classNumber =
      classAt >= 0 || eBiking
        ? [words[classAt + 1], ...words].find((word) => word && /^\d$/.test(word))
        : undefined;
    return entries.filter(({ label, value }) => {
      const name = activityKey(label ?? '');
      // Only the class number has to occur in the label. Other words can be partial IDs.
      return words.every(
        (word) => name.includes(word) || (word !== classNumber && value.includes(word)),
      );
    });
  }
  return entries.filter(({ aliases = [], label = '', value }) => {
    const names = fold([value, label, ...aliases].join(' '));
    return words.every((word) => names.includes(word));
  });
}

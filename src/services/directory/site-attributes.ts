/**
 * @fileoverview Separates filter inputs from amenity words in the campsite export.
 * @module services/directory/site-attributes
 */

import { parseYesNo } from './parse-values.js';

/** The campsite attributes a site filter reads, each with the inputs that do. */
export const ATTRIBUTE_FILTERS: ReadonlyMap<string, readonly string[]> = new Map([
  ['Accessibility', ['accessible']],
  ['Accessible Occupant Message', ['accessible']],
  ['Driveway Entry', ['driveway_entry']],
  ['Driveway Length', ['rig']],
  ['Electricity Hookup', ['hookups', 'min_amps']],
  ['Full Hookup', ['hookups', 'min_amps']],
  ['Max Num of People', ['min_people', 'party_size']],
  ['Max Num of Vehicles', ['rig']],
  ['Max Vehicle Length', ['rig']],
  ['Min Num of People', ['party_size']],
  ['Pets Allowed', ['pets_allowed']],
  ['Proximity to Water', ['water_proximity']],
  ['Sewer Hookup', ['hookups']],
  ['Site Access', ['rig']],
  ['Site Length', ['rig']],
  ['Tent Pad Length', ['rig']],
  ['Tent Pad Width', ['rig']],
  ['Water Hookup', ['hookups']],
]);

/** Some non-amenities repeat their own names, which RIDB also uses for yes. */
const METADATA = new Set([
  'Base Number of People',
  'Base Number of Vehicles',
  'Bed Type',
  'CATEGORY',
  'Checkin Time',
  'Checkout Time',
  'Driveway Grade',
  'Driveway Surface',
  'Hike In Distance to Site',
  'IS EQUIPMENT MANDATORY',
  'MAP NUMBER',
  'Maximum Group Capacity',
  'Placed on Map',
  'Shower/Bath Type',
  'Site Height/Overhead Clearance',
  'Site Width',
]);

/** Affirmative search terms only. FTS would match "potable water" inside "non-potable water". */
export function siteAmenity(name: string, value: string): string | undefined {
  if (ATTRIBUTE_FILTERS.has(name) || METADATA.has(name) || parseYesNo(value, name) !== true) {
    return;
  }
  if (name.endsWith(' Rating') || name.includes('Num of ')) return;
  const amenity = name.toLowerCase().replace(/^accessible /, '');
  if (
    ['sites', 'campsites', 'non-potable water', 'non smoking', 'generator free'].includes(amenity)
  ) {
    return;
  }
  return amenity.replace(/ \((?:fuel not provided|no water)\)$/, '');
}

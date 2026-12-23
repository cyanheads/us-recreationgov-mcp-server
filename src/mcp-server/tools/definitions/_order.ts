/**
 * @fileoverview The `order` input of the finders whose rows carry `bookings_fy`,
 * and `near` as it reads beside it: without `order`, the nearest come first.
 * @module mcp-server/tools/definitions/_order
 */

import { RECORD_ORDERS } from '@/services/query/filters.js';
import { blankAsUnset } from './_page-limit.js';
import { nearSchema, requiredChoice } from './_shared-schemas.js';

export const orderSchema = blankAsUnset(
  requiredChoice(RECORD_ORDERS, 'An order in place of the default.').optional(),
).describe(
  "most_booked puts the highest bookings_fy first and records without one last, so one page holds the most booked places. near and query still decide what matches. bookings_fy counts bookings in one past fiscal year, without lottery applications; it doesn't say how full a place was. Default: nearest first with near, else best match with query, else by name.",
);

export const nearBesideOrderSchema = nearSchema.describe(
  'Only records within a distance of a point, nearest first unless order is given. Geocode a place name first.',
);

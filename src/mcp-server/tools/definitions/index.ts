/**
 * @fileoverview Every tool the server registers.
 * @module mcp-server/tools/definitions
 */

import { findAreasTool } from './find-areas.tool.js';
import { findCampgroundsTool } from './find-campgrounds.tool.js';
import { findCampsitesTool } from './find-campsites.tool.js';
import { findFacilitiesTool } from './find-facilities.tool.js';
import { findPermitEntriesTool } from './find-permit-entries.tool.js';
import { findToursTool } from './find-tours.tool.js';
import { getBookingHistoryTool } from './get-booking-history.tool.js';
import { getFacilitiesTool } from './get-facilities.tool.js';
import { listReferenceTool } from './list-reference.tool.js';

export const allToolDefinitions = [
  findCampgroundsTool,
  findCampsitesTool,
  findFacilitiesTool,
  getFacilitiesTool,
  findPermitEntriesTool,
  findToursTool,
  findAreasTool,
  getBookingHistoryTool,
  listReferenceTool,
];

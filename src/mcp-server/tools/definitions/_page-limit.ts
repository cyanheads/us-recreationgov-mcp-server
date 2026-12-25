/**
 * @fileoverview The `limit` and `offset` inputs of every paged tool, and the
 * readers of numbers and switches that other inputs share with them. The limit's
 * schema follows RECREATION_CLAMP_LIMITS, read on first use rather than at
 * import, so a malformed value fails in `setup()` behind the startup banner.
 * @module mcp-server/tools/definitions/_page-limit
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from '@/config/server-config.js';

/** Fits the largest campground, 456 sites. */
const MAX_LIMIT = 500;
const DEFAULT_LIMIT = 25;

/**
 * Says what to send in place of a value of the wrong type, where Zod names no
 * value to send ("expected number, received string"). Zod words every other
 * problem: a plain message would also replace those of the `.min()` and `.max()`
 * chained on the schema, which name the range.
 */
export const wrongType = (advice: string) => ({
  error: ({ code }: { code: string }) => (code === 'invalid_type' ? advice : undefined),
});

const NOT_WHOLE = 'Must be a whole number.';

/** Zod's own integer check would advertise a safe-integer maximum. */
export const wholeNumber = (minimum: number) =>
  z
    .number(wrongType(NOT_WHOLE))
    .min(minimum)
    .refine(Number.isInteger, NOT_WHOLE)
    .meta({ type: 'integer' });

/** A number, true, or false written as text as that value, and blank text as undefined. */
const readScalar = (value: unknown) => {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (text === '') return;
  if (text === 'true' || text === 'false') return text === 'true';
  return /^-?\d+(?:\.\d+)?$/.test(text) ? Number(text) : value;
};

/**
 * Reads blank text as unset, which is how form clients send a number or a switch
 * nobody touched. `schema` must accept undefined. The framework leaves a value
 * under a preprocess alone, so this also reads `"30"` and `"true"`, as it would.
 */
export const blankAsUnset = <T extends z.ZodType>(schema: T) => z.preprocess(readScalar, schema);

/**
 * The page size. Tools return it from a getter on their input shape, which Zod
 * reads once, after import:
 *
 * ```ts
 * get limit() { return limitSchema(); },
 * ```
 *
 * @param rows - What is counted, to open the description.
 */
export function limitSchema(defaultLimit = DEFAULT_LIMIT, rows = 'Rows') {
  return getServerConfig().clampLimits
    ? blankAsUnset(wholeNumber(1).default(defaultLimit)).describe(
        `${rows} to return. Default ${defaultLimit}; a larger value returns at most ${MAX_LIMIT} and says so.`,
      )
    : blankAsUnset(
        z.int(wrongType(NOT_WHOLE)).min(1).max(MAX_LIMIT).default(defaultLimit),
      ).describe(`${rows} to return, 1 to ${MAX_LIMIT}. Default ${defaultLimit}.`);
}

export const offsetSchema = blankAsUnset(wholeNumber(0).default(0)).describe(
  'Rows to skip. Pass next_offset from the last response, with every other input unchanged.',
);

/** The limit to run with, and what to say when the caller asked for more. */
export function applyLimit(ctx: Context, requested: number): { limit: number; notices: string[] } {
  if (requested <= MAX_LIMIT) return { limit: requested, notices: [] };
  ctx.log.info('Clamped a page limit.', { requested, applied: MAX_LIMIT });
  return {
    limit: MAX_LIMIT,
    notices: [`The limit of ${requested} was lowered to ${MAX_LIMIT}, the most one call returns.`],
  };
}

/** For a tool's output, beside `total`. */
export const nextOffsetSchema = z
  .number()
  .optional()
  .describe('Offset of the next page. Absent on the last one.');

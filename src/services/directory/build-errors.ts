/**
 * @fileoverview The typed failures of a directory build or page-list pass. They
 * surface in the CLI's output, the log, and the recorded last error, never
 * directly in a tool result.
 * @module services/directory/build-errors
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';

/** Stable reasons a build fails for, with the error code each carries. */
const BUILD_FAILURES = {
  /** Another process holds the lease. */
  lease_held: JsonRpcErrorCode.Conflict,
  /** The lease lapsed and another process took it, so nothing may be published. */
  lease_lost: JsonRpcErrorCode.Conflict,
  /** The host didn't answer, or answered with an unexpected status. */
  source_unreachable: JsonRpcErrorCode.ServiceUnavailable,
  /** The export's ETag changed while its members were being read. */
  export_changed: JsonRpcErrorCode.Conflict,
  /** A range request was answered with the whole file. */
  range_ignored: JsonRpcErrorCode.ServiceUnavailable,
  /** The bytes don't form the archive or member the directory describes. */
  export_corrupt: JsonRpcErrorCode.SerializationError,
  /** The export is readable but fails a content check; see `data.check`. */
  export_rejected: JsonRpcErrorCode.ValidationError,
  /** The finished database failed SQLite's own check. */
  index_corrupt: JsonRpcErrorCode.DatabaseError,
  /** One or more sitemap files couldn't be read; the rest were stored. */
  sitemap_incomplete: JsonRpcErrorCode.ServiceUnavailable,
  /** The run passed its total deadline. */
  deadline_exceeded: JsonRpcErrorCode.Timeout,
} as const;
export type BuildFailureReason = keyof typeof BUILD_FAILURES;

/** Which content check an `export_rejected` failed. */
export type RejectionCheck =
  | 'missing_member'
  | 'missing_column'
  | 'too_large'
  | 'unsupported_member'
  | 'field_count'
  | 'repeated_key'
  | 'orphan_campsites'
  | 'too_small'
  | 'shrunk';

/** Builds a failure with its reason on `data.reason`. */
export function buildFailure(
  reason: BuildFailureReason,
  message: string,
  data: Record<string, unknown> = {},
  options?: { cause?: unknown },
): McpError {
  return new McpError(BUILD_FAILURES[reason], message, { ...data, reason }, options);
}

/** An `export_rejected` failure naming the check. */
export function exportRejected(
  check: RejectionCheck,
  message: string,
  data: Record<string, unknown> = {},
): McpError {
  return buildFailure('export_rejected', message, { ...data, check });
}

/** Whether `error` is a build failure with this reason. */
export function hasReason(error: unknown, reason: BuildFailureReason): error is McpError {
  return error instanceof McpError && error.data?.reason === reason;
}

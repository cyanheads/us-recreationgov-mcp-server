/**
 * @fileoverview Background logging for builds, sitemap passes, and the
 * scheduler. None of them runs inside a request, so they write to the
 * framework's logger instead of `ctx.log`.
 * @module services/directory/log
 */

import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { logger, requestContextService } from '@cyanheads/mcp-ts-core/utils';

/** Writes one background log line; tests pass their own. */
export type DirectoryLog = (
  level: 'debug' | 'info' | 'notice' | 'warning' | 'error',
  message: string,
  details?: Record<string, unknown>,
) => void;

/** Writes to the framework's logger, which goes to stderr on stdio. */
export const frameworkLog: DirectoryLog = (level, message, details) => {
  const context = requestContextService.createRequestContext({ operation: 'directory' });
  logger[level](message, { ...context, ...details });
};

/**
 * One line on why something failed, with the root cause in parentheses. Fit for
 * a tool result: it leaves out the path Node appends to a system error.
 */
export function describeFailure(error: unknown): string {
  let root = error;
  while (root instanceof Error && root.cause instanceof Error) root = root.cause;
  return root === error ? reasonOf(error) : `${reasonOf(error)} (${reasonOf(root)})`;
}

function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error instanceof McpError) return error.message;
  // `EACCES: permission denied, open '/path'`
  return error.message.replace(/^(E[A-Z\d]+: [^,]+), .*$/s, '$1');
}

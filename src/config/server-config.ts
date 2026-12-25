/**
 * @fileoverview Server-specific configuration, lazily parsed from environment
 * variables. Framework settings (transport, logging, auth) stay with
 * `@cyanheads/mcp-ts-core` and are never merged here.
 * @module config/server-config
 */

import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

/** Folder the server creates inside the user's cache folder. */
const CACHE_FOLDER_NAME = 'us-recreationgov-mcp-server';

const ServerConfigSchema = z.object({
  mirrorDir: z
    .string()
    .optional()
    .describe('Folder that holds the local Recreation.gov directory.'),
  autoBuild: z
    .stringbool()
    .default(true)
    .describe('Download the directory when it is missing and refresh it daily.'),
  clampLimits: z
    .stringbool()
    .default(true)
    .describe(
      'Lower a limit above 500, and cut a list of IDs over its cap, instead of rejecting them.',
    ),
});

/** Parsed server settings. `mirrorDir` is always absolute. */
export interface ServerConfig {
  autoBuild: boolean;
  clampLimits: boolean;
  mirrorDir: string;
}

/**
 * The user's cache folder plus this server's name: `%LOCALAPPDATA%` on Windows,
 * `~/Library/Caches` on macOS, `$XDG_CACHE_HOME` or `~/.cache` elsewhere. Never
 * the working directory, which `npx` can start anywhere.
 */
export function defaultMirrorDir(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  switch (platform) {
    case 'win32':
      return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), CACHE_FOLDER_NAME);
    case 'darwin':
      return join(home, 'Library', 'Caches', CACHE_FOLDER_NAME);
    default: {
      // The XDG spec says a relative value is invalid and must be ignored.
      const xdg = env.XDG_CACHE_HOME;
      return join(xdg && isAbsolute(xdg) ? xdg : join(home, '.cache'), CACHE_FOLDER_NAME);
    }
  }
}

let cached: ServerConfig | undefined;

/**
 * The server settings, parsed once per process.
 *
 * @throws {McpError} `ConfigurationError` naming the variable that failed.
 */
export function getServerConfig(): ServerConfig {
  if (!cached) {
    const parsed = parseEnvConfig(ServerConfigSchema, {
      mirrorDir: 'RECREATION_MIRROR_DIR',
      autoBuild: 'RECREATION_AUTO_BUILD',
      clampLimits: 'RECREATION_CLAMP_LIMITS',
    });
    cached = { ...parsed, mirrorDir: resolve(parsed.mirrorDir ?? defaultMirrorDir()) };
  }
  return cached;
}

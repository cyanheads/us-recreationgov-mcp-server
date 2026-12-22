/**
 * @fileoverview Tests for the server's own settings: where the directory lives
 * by default on each platform, and strict parsing of the environment.
 * @module tests/config/server-config.test
 */

import { join, resolve } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultMirrorDir } from '@/config/server-config.js';

const FOLDER = 'us-recreationgov-mcp-server';

describe('defaultMirrorDir', () => {
  const home = '/home/pat';

  it('uses ~/Library/Caches on macOS, whatever XDG_CACHE_HOME says', () => {
    expect(defaultMirrorDir({ XDG_CACHE_HOME: '/xdg' }, 'darwin', home)).toBe(
      join(home, 'Library', 'Caches', FOLDER),
    );
  });

  it('uses %LOCALAPPDATA% on Windows', () => {
    expect(defaultMirrorDir({ LOCALAPPDATA: '/local' }, 'win32', home)).toBe(
      join('/local', FOLDER),
    );
  });

  it('falls back to AppData/Local under the home folder on Windows', () => {
    expect(defaultMirrorDir({ LOCALAPPDATA: '' }, 'win32', home)).toBe(
      join(home, 'AppData', 'Local', FOLDER),
    );
  });

  it.each(['linux', 'freebsd'] as const)('uses $XDG_CACHE_HOME on %s', (platform) => {
    expect(defaultMirrorDir({ XDG_CACHE_HOME: '/var/cache/pat' }, platform, home)).toBe(
      join('/var/cache/pat', FOLDER),
    );
  });

  it.each([
    ['is absent', undefined],
    ['is empty', ''],
    ['is relative, which would land in the working folder', 'cache'],
  ])('uses ~/.cache on Linux when XDG_CACHE_HOME %s', (_when, value) => {
    expect(defaultMirrorDir({ XDG_CACHE_HOME: value }, 'linux', home)).toBe(
      join(home, '.cache', FOLDER),
    );
  });
});

describe('getServerConfig', () => {
  beforeEach(() => {
    vi.resetModules(); // the settings are parsed once per process
    for (const name of ['MIRROR_DIR', 'AUTO_BUILD', 'CLAMP_LIMITS']) {
      vi.stubEnv(`RECREATION_${name}`, undefined);
    }
  });
  afterEach(() => vi.unstubAllEnvs());

  const load = async () => (await import('@/config/server-config.js')).getServerConfig();

  it('builds, refreshes, and clamps by default, in the cache folder', async () => {
    expect(await load()).toEqual({
      autoBuild: true,
      clampLimits: true,
      mirrorDir: defaultMirrorDir(),
    });
  });

  it.each([
    ['false', false],
    ['0', false],
    ['no', false],
    ['OFF', false],
    ['true', true],
    ['1', true],
  ])('reads %s as %s', async (text, value) => {
    vi.stubEnv('RECREATION_AUTO_BUILD', text);
    vi.stubEnv('RECREATION_CLAMP_LIMITS', text);
    expect(await load()).toMatchObject({ autoBuild: value, clampLimits: value });
  });

  it('rejects a boolean it cannot read and names the variable', async () => {
    vi.stubEnv('RECREATION_AUTO_BUILD', 'maybe');
    await expect(load()).rejects.toMatchObject({
      code: JsonRpcErrorCode.ConfigurationError,
      message: expect.stringContaining('RECREATION_AUTO_BUILD'),
    });
  });

  it('makes a relative folder absolute', async () => {
    vi.stubEnv('RECREATION_MIRROR_DIR', 'mirror');
    expect((await load()).mirrorDir).toBe(resolve('mirror'));
  });

  it.each(['', `\${user_config.mirror_dir}`])(
    'keeps the default when a host forwards the unset option as %j',
    async (value) => {
      vi.stubEnv('RECREATION_MIRROR_DIR', value);
      vi.stubEnv('RECREATION_AUTO_BUILD', value);
      expect(await load()).toMatchObject({ autoBuild: true, mirrorDir: defaultMirrorDir() });
    },
  );
});

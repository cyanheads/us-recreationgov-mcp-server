/**
 * @fileoverview Tests for the one line that says why something failed, which
 * ends up in the log, in `control.db`, and in tool results, and for the way
 * background work writes to the framework's logger.
 * @module tests/services/directory/log.test
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildFailure } from '@/services/directory/build-errors.js';
import { describeFailure, frameworkLog } from '@/services/directory/log.js';
import { tempDir } from '../../fixtures/temp-dir.js';

describe('describeFailure', () => {
  it('gives the message', () => {
    expect(describeFailure(new Error('The host is down.'))).toBe('The host is down.');
    expect(describeFailure('stopped')).toBe('stopped');
  });

  it('leaves out the path of a system error', () => {
    const missing = join(tempDir(), 'current.json');
    let error: unknown;
    try {
      readFileSync(missing);
    } catch (thrown) {
      error = thrown;
    }
    expect((error as Error).message).toContain(missing);
    expect(describeFailure(error)).toBe('ENOENT: no such file or directory');
  });

  it('adds the root cause, however deep it is', () => {
    const root = new Error("EACCES: permission denied, open '/srv/mirror/v1/control.db'");
    const wrapped = new Error('The store is closed.', { cause: root });
    const failure = buildFailure(
      'source_unreachable',
      'www.recreation.gov did not answer.',
      {},
      {
        cause: wrapped,
      },
    );
    expect(describeFailure(failure)).toBe(
      'www.recreation.gov did not answer. (EACCES: permission denied)',
    );
    expect(describeFailure(new Error('It failed.', { cause: 'a string' }))).toBe('It failed.');
  });

  it('keeps every word of a build failure', () => {
    const message = 'The export holds 3 rows of Tours, down from 10. If that is right, accept it.';
    expect(describeFailure(buildFailure('export_rejected', message))).toBe(message);
  });

  // What Node says behind a TLS proxy.
  it('keeps the advice in an error that names no path', () => {
    const cause = new Error(
      'unable to verify the first certificate; if the root CA is installed locally, try running Node.js with --use-system-ca',
    );
    expect(describeFailure(new TypeError('fetch failed', { cause }))).toContain('--use-system-ca');
  });
});

describe('frameworkLog', () => {
  it('writes the line with its details at the level asked for', () => {
    const notice = vi.spyOn(logger, 'notice').mockImplementation(() => {});
    onTestFinished(() => notice.mockRestore());
    frameworkLog('notice', 'Building.', { bytes: 7 });
    expect(notice).toHaveBeenCalledExactlyOnceWith(
      'Building.',
      expect.objectContaining({
        bytes: 7,
        operation: 'directory',
        requestId: expect.any(String),
      }),
    );
  });
});

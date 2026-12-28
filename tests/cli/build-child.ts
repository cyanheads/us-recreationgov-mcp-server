/**
 * @fileoverview `us-recreationgov-build` as a process of its own, reading from a
 * test's host. It is `src/cli/build-directory.ts` with two additions, both from
 * the `BUILD_CHILD` variable, which a server passes on to the builds it starts:
 * where to download from, and a line to the test that breaks when the process
 * ends, however it ends and whoever started it.
 * @module tests/cli/build-child
 */

import { once } from 'node:events';
import { connect } from 'node:net';
import type { BuildSources } from '../../src/cli/_run-build.js';

/** The value of `BUILD_CHILD`, as JSON. */
export interface BuildChildSetup {
  /** How far ahead of the real time this process's clock is. */
  clockAheadMs: number;
  /** Port of 127.0.0.1 that hears which process this is and when it ends. */
  lifelinePort: number;
  sources: BuildSources;
  waitForDisconnect: boolean;
}

const { clockAheadMs, lifelinePort, sources, waitForDisconnect } = JSON.parse(
  process.env.BUILD_CHILD ?? '',
) as BuildChildSetup;
const args = process.argv.slice(2);

const lifeline = connect(lifelinePort, '127.0.0.1');
await once(lifeline, 'connect');
lifeline.write(`${process.pid} ${args.join(' ')}\n`);
lifeline.unref();

if (clockAheadMs > 0) {
  const { now } = Date;
  Date.now = () => now() + clockAheadMs;
}

if (waitForDisconnect && process.connected) await once(process, 'disconnect');
const { runBuild } = await import('../../src/cli/_run-build.js');
process.exit(await runBuild(args, sources));

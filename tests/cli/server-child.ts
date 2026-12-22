/**
 * @fileoverview The part of a running server that starts builds: the real
 * scheduler, over one of the two transports, with `build-child.ts` as its build
 * script. It prints the process ID of each build it starts and then waits to be
 * stopped.
 *
 * Usage: `server-child.ts <stdio|http> <mirror folder>`
 * @module tests/cli/server-child
 */

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Transport } from '../../src/services/directory/refresh-scheduler.js';

const [transport, mirrorDir = ''] = process.argv.slice(2);
const { startScheduler } = await import('../../src/services/directory/refresh-scheduler.js');

await startScheduler(transport as Transport, {
  autoBuild: true,
  entry: fileURLToPath(new URL('./build-child.ts', import.meta.url)),
  mirrorDir,
  spawn: (...command) => {
    const child = spawn(...command);
    process.stdout.write(`started ${child.pid}\n`);
    return child;
  },
});
// The scheduler's timer doesn't keep a process alive; an open connection to a client does.
process.stdin.resume();

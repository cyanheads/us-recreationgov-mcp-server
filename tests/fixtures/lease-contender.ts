/**
 * @fileoverview A process that competes for the export lease. It prints `ready`
 * once `control.db` is open, claims on the first byte of input, prints `won` or
 * `lost`, and exits without releasing, as a killed builder would.
 * @module tests/fixtures/lease-contender
 */

import { once } from 'node:events';

if (process.versions.bun === undefined) {
  // Node runs TypeScript but doesn't map the `.js` in an import to the `.ts` beside it.
  const { registerHooks } = await import('node:module'); // absent from Bun
  registerHooks({
    resolve(specifier, context, next) {
      const isSource = specifier.startsWith('.') && !context.parentURL?.includes('/node_modules/');
      return next(isSource ? specifier.replace(/\.js$/, '.ts') : specifier, context);
    },
  });
}

const [dir = '', owner = ''] = process.argv.slice(2);
const { ControlDb } = await import('../../src/services/directory/control-db.js');
const control = await ControlDb.open(dir);
process.stdout.write('ready\n');
await once(process.stdin, 'data');
process.stdout.write(control.claimLease('export', owner) ? 'won\n' : 'lost\n');
control.close();
process.stdin.destroy();

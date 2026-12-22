/**
 * @fileoverview Lets Node run a script straight from the TypeScript source, when
 * loaded with `--import`: maps `@/` to `src/` and the `.js` in an import to the
 * `.ts` beside it. Bun does both by itself and has no `registerHooks`.
 * @module tests/cli/source-hooks
 */

import { registerHooks } from 'node:module';

const SOURCE = new URL('../../src/', import.meta.url).href;

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.includes('/node_modules/')) return next(specifier, context);
    if (specifier.startsWith('@/')) {
      return next(specifier.replace('@/', SOURCE).replace(/\.js$/, '.ts'), context);
    }
    const isSource = specifier.startsWith('.');
    return next(isSource ? specifier.replace(/\.js$/, '.ts') : specifier, context);
  },
});

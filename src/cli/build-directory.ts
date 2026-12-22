#!/usr/bin/env node
/**
 * @fileoverview `us-recreationgov-build`: builds or refreshes the local
 * Recreation.gov directory. The server starts this same file as a child process
 * for its own refreshes.
 * @module cli/build-directory
 */

import { runBuild } from './_run-build.js';

process.exit(await runBuild(process.argv.slice(2)));

/**
 * @fileoverview Tests for builds whose server is killed under them. The server
 * is a process that runs the real scheduler, and it starts the builds itself:
 * over stdio the export build outlives it, and everything else ends with it.
 * @module tests/cli/server-lifetime.test
 */

import { readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ControlDb } from '@/services/directory/control-db.js';
import { readListed, versionDir } from '@/services/directory/current-files.js';
import { findGeneration } from '@/services/directory/generation.js';
import { EXPORT_ETAG } from '../fixtures/export-host.js';
import { tempDir } from '../fixtures/temp-dir.js';
import { DOWNLOADS, type HeldRequest, LoopbackHost, PAGE_LISTS } from './loopback-host.js';
import { type Build, Processes, type Started } from './processes.js';

interface RunningServer {
  /** The two builds it started, once each has reached its held request. */
  builds: () => Promise<{ exportBuild: Build; sitemapsBuild: Build }>;
  heldExport: HeldRequest;
  host: LoopbackHost;
  mirrorDir: string;
  server: Started;
}

/** Starts a server on an empty folder, whose two builds will stop in the middle of their work. */
function useServer(transport: 'http' | 'stdio'): RunningServer {
  const setup = {} as RunningServer;
  let processes: Processes;

  beforeAll(async () => {
    const mirrorDir = tempDir();
    const [host, opened] = await Promise.all([LoopbackHost.start(), Processes.open()]);
    processes = opened;
    const heldExport = host.hold('download 5');
    const heldPages = host.hold(PAGE_LISTS[1]);
    const server = processes.server(host, mirrorDir, transport);
    const builds = async () => {
      await Promise.all([heldExport.reached, heldPages.reached]);
      const [exportBuild, sitemapsBuild] = await Promise.all([
        processes.running('--scheduled export'),
        processes.running('--scheduled sitemaps'),
      ]);
      return { exportBuild, sitemapsBuild };
    };
    Object.assign(setup, { builds, heldExport, host, mirrorDir, server });
    for (const [pid] of await server.printed(/started (\d+)/, 2)) processes.adopt(Number(pid));
  });
  afterAll(async () => {
    await processes.stop();
    await setup.host.stop();
  });
  return setup;
}

/** The files beside `control.db`, and what it says about both jobs. */
async function look(mirrorDir: string) {
  const dir = versionDir(mirrorDir);
  const control = await ControlDb.open(dir);
  try {
    const [exportJob, sitemapsJob] = (['export', 'sitemaps'] as const).map((job) => ({
      failures: control.job(job).failures,
      isLeased: control.leaseExpiry(job) !== undefined,
      isDone: control.job(job).lastSuccessAt !== undefined,
    }));
    const files = readdirSync(dir).filter((name) => !name.startsWith('control.db'));
    return { exportJob, files: files.sort(), sitemapsJob };
  } finally {
    control.close();
  }
}

const RUNNING = { failures: 0, isLeased: true, isDone: false };
const DONE = { failures: 0, isLeased: false, isDone: true };
const STOPPED = { failures: 0, isLeased: false, isDone: false };

describe('a stdio server that is killed', () => {
  const setup = useServer('stdio');
  let exportBuild: Build;

  beforeAll(async () => {
    const builds = await setup.builds();
    exportBuild = builds.exportBuild;
    setup.server.kill('SIGKILL');
    await builds.sitemapsBuild.ended;
  });

  it('takes the page-list run with it, which keeps what it has read', async () => {
    const { exportJob, sitemapsJob } = await look(setup.mirrorDir);
    expect(sitemapsJob).toEqual(STOPPED);
    expect(exportJob).toEqual(RUNNING);
    const listed = await readListed(versionDir(setup.mirrorDir));
    expect(Object.keys(listed?.files ?? {})).toEqual([PAGE_LISTS[0]]);
  });

  describe('and the export build it leaves behind', () => {
    beforeAll(async () => {
      setup.heldExport.release();
      await exportBuild.ended;
    });

    it('finishes and publishes', async () => {
      const { exportJob, files } = await look(setup.mirrorDir);
      expect(exportJob).toEqual(DONE);
      expect(files).toEqual(['current.json', 'directory-0f1e2d3c.db', 'listed.json']);
      expect(await findGeneration(versionDir(setup.mirrorDir))).toMatchObject({
        etag: EXPORT_ETAG,
        counts: { facilities: 10 },
      });
      expect(setup.host.downloads).toBe(DOWNLOADS);
    });
  });
});

describe('an HTTP server that is killed', () => {
  const setup = useServer('http');

  beforeAll(async () => {
    const { exportBuild, sitemapsBuild } = await setup.builds();
    setup.server.kill('SIGKILL');
    await Promise.all([exportBuild.ended, sitemapsBuild.ended, setup.server.closed]);
  });

  it('takes both builds with it, and neither counts as a failure', async () => {
    const { exportJob, files, sitemapsJob } = await look(setup.mirrorDir);
    expect(exportJob).toEqual(STOPPED);
    expect(sitemapsJob).toEqual(STOPPED);
    expect(files).toEqual(['listed.json']);
    expect(setup.host.downloads).toBeLessThan(DOWNLOADS);
  });

  it('has had their last words on its stderr', () => {
    expect(setup.server.messages.filter((message) => message.startsWith('Stopped by'))).toEqual([
      'Stopped by the end of the server.',
      'Stopped by the end of the server.',
    ]);
  });
});

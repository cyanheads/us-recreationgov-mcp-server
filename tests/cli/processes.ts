/**
 * @fileoverview Starts real processes from the TypeScript source and hears how
 * each ends, those a test's own child started included. {@link Processes.stop}
 * kills whatever is still running, by process ID.
 *
 * ```ts
 * const processes = await Processes.open();
 * const build = processes.build(host, mirrorDir, ['--scheduled', 'export']);
 * expect(await build.exited).toEqual({ code: 0, signal: null });
 * await processes.stop();
 * ```
 * @module tests/cli/processes
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../fixtures/temp-dir.js';
import type { BuildChildSetup } from './build-child.js';
import type { LoopbackHost } from './loopback-host.js';

const script = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const BUILD_CHILD = script('./build-child.ts');
const SERVER_CHILD = script('./server-child.ts');
/** What an operator or a server runs, once compiled. It reads the real hosts. */
export const BUILD_ENTRY = script('../../src/cli/build-directory.ts');

/** Runtime flags that let it run the source. The scheduler passes them on to its builds. */
const RUNTIME_FLAGS = process.versions.bun
  ? []
  : ['--import', new URL('./source-hooks.ts', import.meta.url).href];

export interface StartOptions {
  /** How far ahead of the real time the process's clock is. */
  clockAheadMs?: number;
  /** Close the channel at spawn. In the observed case, deliver disconnect before starting the build. */
  disconnect?: 'pending' | 'observed';
  /** Largest file the process can write, as a disk with this much room left. In KB, or half that where `sh` counts in 512-byte blocks. */
  fileLimitKb?: number;
}

/** How a process ended. */
export interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

/** A process this one started. */
export class Started {
  /** Resolves when it has ended and all output has arrived, that of its own children included. */
  readonly closed: Promise<Exit>;
  readonly exited: Promise<Exit>;
  readonly pid: number;
  /** Everything it wrote to stdout and stderr, in the order it arrived. */
  output = '';
  readonly #child: ChildProcess;
  readonly #waiting = new Set<() => void>();

  constructor(child: ChildProcess) {
    this.#child = child;
    this.pid = child.pid ?? 0;
    this.exited = once(child, 'exit').then(([code, signal]) => ({ code, signal }));
    this.closed = once(child, 'close').then(([code, signal]) => ({ code, signal }));
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding('utf8').on('data', (text: string) => {
        this.output += text;
        for (const check of this.#waiting) check();
      });
    }
  }

  kill(signal: NodeJS.Signals): void {
    this.#child.kill(signal);
  }

  /** Resolves with the groups of the first `count` matches, once the output has that many. */
  printed(pattern: RegExp, count = 1): Promise<string[][]> {
    return new Promise((resolve) => {
      const check = () => {
        const matches = [...this.output.matchAll(new RegExp(pattern, 'g'))];
        if (matches.length < count) return;
        this.#waiting.delete(check);
        resolve(matches.slice(0, count).map((match) => match.slice(1)));
      };
      this.#waiting.add(check);
      check();
    });
  }

  /** The messages it logged, from the JSON lines a server's build writes. */
  get messages(): string[] {
    return this.output
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => (JSON.parse(line) as { msg: string }).msg)
      .filter((message) => !message.startsWith('Logger '));
  }
}

/** A build process, whoever started it. */
export interface Build {
  /** Its arguments, joined with spaces. */
  args: string;
  ended: Promise<void>;
  pid: number;
}

export class Processes {
  readonly #builds: Build[] = [];
  readonly #home = tempDir();
  readonly #lifeline: Server;
  /** Processes that may still be running. */
  readonly #running = new Set<number>();
  readonly #waiting = new Set<() => void>();

  private constructor() {
    this.#lifeline = createServer((socket) => this.#hear(socket));
  }

  static async open(): Promise<Processes> {
    const processes = new Processes();
    processes.#lifeline.listen(0, '127.0.0.1');
    await once(processes.#lifeline, 'listening');
    return processes;
  }

  /** Kills what still runs and waits for it to be gone. */
  async stop(): Promise<void> {
    for (const pid of this.#running) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
    this.#lifeline.close();
    await once(this.#lifeline, 'close'); // waits for each connected process to end
  }

  /** Starts a build of `host`'s export into `mirrorDir`, as a server's child or an operator does. */
  build(
    host: LoopbackHost,
    mirrorDir: string,
    args: readonly string[],
    options: StartOptions = {},
  ): Started {
    return this.#start([BUILD_CHILD, ...args], this.#env(host, mirrorDir, options), options);
  }

  /** Starts a server that builds from `host` into `mirrorDir`. */
  server(host: LoopbackHost, mirrorDir: string, transport: 'http' | 'stdio'): Started {
    return this.#start([SERVER_CHILD, transport, mirrorDir], this.#env(host, mirrorDir));
  }

  /** Starts the shipped script, with an environment an operator's terminal has. */
  entry(mirrorDir: string, args: readonly string[]): Started {
    return this.#start([BUILD_ENTRY, ...args], { RECREATION_MIRROR_DIR: mirrorDir });
  }

  /** The build started with these arguments, once it is running. */
  running(args: string): Promise<Build> {
    return new Promise((resolve) => {
      const check = () => {
        const build = this.#builds.find((candidate) => candidate.args === args);
        if (!build) return;
        this.#waiting.delete(check);
        resolve(build);
      };
      this.#waiting.add(check);
      check();
    });
  }

  /** Has {@link stop} kill a process that a server started, before it has said anything. */
  adopt(pid: number): void {
    this.#running.add(pid);
  }

  #env(host: LoopbackHost, mirrorDir: string, { clockAheadMs = 0, disconnect }: StartOptions = {}) {
    const { port: lifelinePort } = this.#lifeline.address() as AddressInfo;
    const setup: BuildChildSetup = {
      clockAheadMs,
      lifelinePort,
      sources: host.sources,
      waitForDisconnect: disconnect === 'observed',
    };
    return {
      BUILD_CHILD: JSON.stringify(setup),
      NODE_ENV: 'production', // logs JSON lines to stderr
      RECREATION_MIRROR_DIR: mirrorDir,
    };
  }

  #start(
    args: readonly string[],
    env: Record<string, string>,
    { fileLimitKb, disconnect }: StartOptions = {},
  ): Started {
    const command = [process.execPath, ...RUNTIME_FLAGS, ...args];
    const [file = '', ...rest] = fileLimitKb
      ? ['/bin/sh', '-c', 'ulimit -f "$0" && exec "$@"', String(fileLimitKb), ...command]
      : command;
    const child = spawn(file, rest, {
      cwd: this.#home,
      env: {
        // Nothing of the test runner's own environment, and no folder of the user's.
        HOME: this.#home,
        LOGS_DIR: `${this.#home}/logs`,
        PATH: process.env.PATH ?? '',
        TMPDIR: this.#home,
        ...env,
      },
      stdio: ['pipe', 'pipe', 'pipe', ...(disconnect ? (['ipc'] as const) : [])],
    });
    if (disconnect) child.disconnect();
    const started = new Started(child);
    this.#running.add(started.pid);
    started.exited.then(() => this.#running.delete(started.pid));
    return started;
  }

  #hear(socket: Socket): void {
    const ended = Promise.withResolvers<void>();
    let line = '';
    let pid: number | undefined;
    socket.setEncoding('utf8').on('data', (text: string) => {
      line += text;
      if (pid !== undefined || !line.includes('\n')) return;
      const [id = '', ...args] = line.trim().split(' ');
      pid = Number(id);
      this.#running.add(pid);
      this.#builds.push({ args: args.join(' '), ended: ended.promise, pid });
      for (const check of this.#waiting) check();
    });
    socket.on('error', () => {}); // a killed process resets the connection
    socket.on('close', () => {
      if (pid !== undefined) this.#running.delete(pid);
      ended.resolve();
    });
  }
}

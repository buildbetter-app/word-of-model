import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { CliReply, Scenario, Transcript } from './transcript.ts';

export const WAIT_MS = 15_000;
export const elapsed = (start: number) => Math.round(performance.now() - start);

export async function deadline<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(label)), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

export async function until<T>(read: () => T | undefined, label: string, ms = WAIT_MS): Promise<T> {
  const end = performance.now() + ms;
  do {
    const item = read();
    if (item !== undefined) return item;
    await delay(10);
  } while (performance.now() < end);
  throw new Error(label);
}

export type Persona = { home?: string };
export type Env = Record<string, string>;
export const childEnv = (home: string, extra: Env = {}): Env => ({ HOME: home, USERPROFILE: home, TZ: 'UTC', LANG: 'C', ...extra });

export class Sandbox {
  readonly path: string;
  readonly scenario: Scenario;
  readonly bundle: string;
  readonly transcript: Transcript;
  private readonly cleanups: (() => Promise<unknown>)[] = [];

  constructor(scenario: Scenario, bundle: string, transcript: Transcript) {
    this.scenario = scenario;
    this.bundle = bundle;
    this.transcript = transcript;
    this.path = mkdtempSync(join(tmpdir(), 'wom-e2e-'));
    transcript.redactPath(this.path, `<${scenario}-tmp>`);
  }

  home(persona?: Persona): string {
    const home = mkdtempSync(join(this.path, 'home-'));
    const previous = persona?.home === undefined ? undefined : join(persona.home, '.config', 'wom');
    if (previous && existsSync(previous)) {
      const next = join(home, '.config', 'wom');
      cpSync(previous, next, { recursive: true });
      // cp preserves file modes but creates directories using the caller's umask.
      chmodSync(next, statSync(previous).mode & 0o777);
    }
    return home;
  }

  defer(task: () => Promise<unknown>): void {
    this.cleanups.push(task);
  }

  async close(): Promise<void> {
    const errors: unknown[] = [];
    try {
      for (const task of this.cleanups.reverse()) {
        try { await task(); } catch (error) { errors.push(error); }
      }
    } finally {
      rmSync(this.path, { recursive: true, force: true });
    }
    if (errors.length) throw new AggregateError(errors, 'Test process cleanup failed');
  }
}

export class Child {
  readonly proc: ChildProcessWithoutNullStreams;
  readonly done: Promise<CliReply>;
  stdout = '';
  stderr = '';
  closed = false;
  private spawnError: Error | undefined;

  constructor(program: string, argv: readonly string[], cwd: string, env: Env) {
    this.proc = spawn(program, argv, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    for (const stream of ['stdout', 'stderr'] as const) {
      this.proc[stream].setEncoding('utf8').on('data', (chunk: string) => { this[stream] += chunk; });
    }
    this.proc.stdin.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED') this.spawnError = error;
    });
    this.proc.on('error', (error) => { this.spawnError = error; });
    this.done = new Promise((resolve) => this.proc.once('close', (code, signal) => {
      this.closed = true;
      resolve({ stdout: this.stdout, stderr: this.stderr, exit_code: code, signal });
    }));
  }

  async line(index: number): Promise<string> {
    return until(() => {
      if (this.spawnError) throw this.spawnError;
      const lines = this.stdout.split('\n');
      if (index < lines.length - 1) return lines[index];
      if (this.closed) throw new Error(`Process exited before stdout line ${index + 1}`);
      return undefined;
    }, `No complete stdout line ${index + 1}`);
  }

  async stop(signal: NodeJS.Signals = 'SIGTERM'): Promise<CliReply> {
    if (!this.closed && this.proc.exitCode === null && this.proc.signalCode === null) this.proc.kill(signal);
    try {
      return await deadline(this.done, 2_000, 'Child did not exit');
    } catch {
      if (!this.closed && this.proc.exitCode === null && this.proc.signalCode === null) this.proc.kill('SIGKILL');
      return deadline(this.done, 5_000, 'Child could not be reaped');
    }
  }
}

type CliOptions = { persona?: Persona; stdin?: string; env?: Env; preload?: string; beforeRecord?: (reply: CliReply) => void };

export async function cli(box: Sandbox, argv: readonly string[], options: CliOptions = {}): Promise<CliReply> {
  const home = box.home(options.persona);
  if (options.persona) options.persona.home = home;
  const start = performance.now();
  const child = new Child(process.execPath, [
    ...(options.preload ? ['--import', options.preload] : []), box.bundle, ...argv,
  ], box.path, childEnv(home, options.env));
  child.proc.stdin.end(options.stdin);
  let result: CliReply;
  try {
    result = await deadline(child.done, WAIT_MS * 3, 'CLI timed out');
  } catch (error) {
    result = await child.stop();
    record(result);
    throw error;
  }
  record(result);
  assert.equal(result.signal, null, 'CLI did not exit normally');
  return result;

  function record(response: CliReply): void {
    options.beforeRecord?.(response);
    box.transcript.record({
      scenario: box.scenario, surface: argv[0] === 'admin' ? 'admin' : 'cli', request: { argv, stdin: options.stdin },
      response, ms: elapsed(start), exit_code: response.exit_code,
    });
  }
}

export type ServiceProcess = {
  child: Child; origin: URL; port: number; db: string; stop: (signal?: NodeJS.Signals) => Promise<CliReply>;
};

export async function service(box: Sandbox, options: { db?: string; snapshot?: string; env?: Env } = {}): Promise<ServiceProcess> {
  const db = options.db ?? join(box.path, 'wom.sqlite');
  const child = new Child(process.execPath, [box.bundle, 'serve', '--host', '127.0.0.1', '--port', '0', '--db', db,
    ...(options.snapshot ? ['--snapshot', options.snapshot] : []),
  ], box.path, childEnv(box.home(), options.env));
  child.proc.stdin.end();
  const start = performance.now();
  let stopped: Promise<CliReply> | undefined;
  function stop(signal?: NodeJS.Signals): Promise<CliReply> {
    return stopped ??= child.stop(signal).then((result) => {
      box.transcript.serviceLog(result.stdout, result.stderr);
      return result;
    });
  }
  box.defer(stop);
  try {
    const line = await child.line(0);
    const listening = JSON.parse(line) as { port: number };
    assert(Number.isInteger(listening.port) && listening.port > 0 && listening.port <= 65_535, 'Expected a bound port');
    assert.deepEqual(listening, { event: 'listening', host: '127.0.0.1', port: listening.port });
    return { child, origin: new URL(`http://127.0.0.1:${listening.port}`), port: listening.port, db, stop };
  } catch (error) {
    await stop();
    throw new Error(`No listening event after ${elapsed(start)} ms; see service.log`, { cause: error });
  }
}

export function serviceRequests(child: Child): unknown[] {
  return child.stdout.split('\n').slice(1).filter(Boolean).map((line) => JSON.parse(line) as unknown);
}

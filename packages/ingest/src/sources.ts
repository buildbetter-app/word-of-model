import { spawnSync } from 'node:child_process';
import { open } from 'node:fs/promises';
import { IngestError, fail, type IngestCode } from './shared.ts';

export const MODELS_DEV_URL = new URL('https://models.dev/api.json');
const TERMINAL_GIT_URL = 'https://github.com/harbor-framework/terminal-bench';
const COMMIT = /^[0-9a-f]{40}$/;
const TIMEOUT_MS = 60_000;
export const MODELS_MAX_BYTES = 32 * 1024 * 1024;
export const ARCHIVE_MAX_BYTES = 64 * 1024 * 1024;

export function terminalArchiveUrl(revision: string): URL {
  if (!COMMIT.test(revision)) fail('terminal_revision');
  return new URL(`https://codeload.github.com/harbor-framework/terminal-bench/tar.gz/${revision}`);
}

export function readTerminalRevision(value: string): string {
  const revision = value.endsWith('\n') ? value.slice(0, -1) : value;
  if (!COMMIT.test(revision)) fail('terminal_revision');
  return revision;
}

export async function download(url: URL, destination: string, maxBytes: number, fetcher = fetch): Promise<void> {
  if (url.href !== 'https://models.dev/api.json' &&
      !/^https:\/\/codeload\.github\.com\/harbor-framework\/terminal-bench\/tar\.gz\/[0-9a-f]{40}$/.test(url.href)) {
    fail('download_failed');
  }
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await fetcher(url, { redirect: 'error', signal });
    if (response.status !== 200 || response.redirected || response.body === null) {
      await response.body?.cancel();
      fail('download_failed');
    }
    if (Number(response.headers.get('content-length')) > maxBytes) {
      await response.body.cancel();
      fail('download_limit');
    }
    const handle = await open(destination, 'wx', 0o600);
    const reader = response.body.getReader();
    let bytes = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > maxBytes) fail('download_limit');
        await handle.writeFile(chunk.value);
      }
    } finally {
      // Cancelling after a size failure closes the network stream without waiting for its tail.
      void reader.cancel().catch(() => undefined);
      await handle.close();
    }
  } catch (error) {
    if (error instanceof IngestError) throw error;
    fail('download_failed');
  }
}

/** Never inherit credential helpers, shell overrides, locale, or TAR_OPTIONS. */
export function runCommand(
  program: 'git' | 'tar', args: string[], options: { cwd?: string; input?: string; maxBuffer: number; code: IngestCode },
): Buffer {
  const result = spawnSync(program, args, {
    cwd: options.cwd, input: options.input, encoding: 'buffer', maxBuffer: options.maxBuffer,
    timeout: TIMEOUT_MS, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  if (result.error !== undefined || result.status !== 0) fail(options.code);
  return result.stdout;
}

export function resolveTerminalRevision(cwd: string, run = runCommand): string {
  try {
    const output = run('git', ['-c', 'http.followRedirects=false', 'ls-remote', TERMINAL_GIT_URL, 'refs/heads/main'],
      { cwd, maxBuffer: 4096, code: 'terminal_revision' }).toString('ascii');
    const match = /^([0-9a-f]{40})\trefs\/heads\/main\n$/.exec(output);
    if (match?.[1] === undefined) fail('terminal_revision');
    return match[1];
  } catch {
    fail('terminal_revision');
  }
}

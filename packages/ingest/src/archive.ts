import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fail } from './shared.ts';
import { ARCHIVE_MAX_BYTES, runCommand } from './sources.ts';
import type { Submission } from './terminal-bench.ts';

export const SUBMISSION_MAX_BYTES = 1024 * 1024;
export const SUBMISSION_MAX_FILES = 2000;
const COMMAND_MAX_MS = 60_000;

// GNU tar in C locale, with C-quoted member names. Do not decode escapes or use
// any listed path as a destination. Non-regular members never get selected.
const LISTED = /^(\S)\S{9}\s+\d+\/\d+\s+(\d+)\s+\d{4}-\d\d-\d\d\s+\d\d:\d\d:\d\d(?:\.\d+)?\s+"((?:[^"\\]|\\.)*)"/;
const DIRECT = /^([A-Za-z0-9._-]+)\/leaderboard\/submissions\/([^/\\"\x00-\x1f\x7f]+\.json)$/;

type Member = { path: string; name: string; size: number };
export type Archive = { files: Iterable<Submission>; rejected: Map<string, number>; rejectedPaths: { reason: string; raw: string }[] };

/** Stream only the approved members to stdout. Tar never creates filesystem paths or links. */
async function extract(archive: string, directory: string, members: Member[]): Promise<void> {
  mkdirSync(directory, { mode: 0o700 });
  if (members.length === 0) return;
  const child = spawn('tar', [
    '--extract', '--to-stdout', '--gzip', '--no-recursion', '--no-wildcards', '--verbatim-files-from',
    '--file', archive, '--files-from=-',
  ], { env: { PATH: process.env.PATH, LC_ALL: 'C' }, stdio: ['pipe', 'pipe', 'ignore'] });
  const done = new Promise<boolean>(resolve => {
    child.once('error', () => resolve(false));
    child.once('close', code => resolve(code === 0));
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), COMMAND_MAX_MS);
  child.stdin.on('error', () => { /* exit status is checked below */ });
  child.stdin.end(members.map(row => `${row.path}\n`).join(''));

  let index = 0;
  let offset = 0;
  let file = Buffer.alloc(members[index]?.size ?? 0);
  function finishFile(): void {
    const row = members[index];
    if (row === undefined) fail('terminal_archive');
    writeFileSync(join(directory, row.name), file, { flag: 'wx', mode: 0o600 });
    index++;
    offset = 0;
    file = Buffer.alloc(members[index]?.size ?? 0);
  }
  function finishEmptyFiles(): void {
    while (index < members.length && file.length === 0) finishFile();
  }
  try {
    finishEmptyFiles();
    for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
      let consumed = 0;
      while (consumed < chunk.length) {
        if (index >= members.length) fail('terminal_archive');
        const count = Math.min(file.length - offset, chunk.length - consumed);
        chunk.copy(file, offset, consumed, consumed + count);
        offset += count;
        consumed += count;
        if (offset === file.length) {
          finishFile();
          finishEmptyFiles();
        }
      }
    }
    if (!(await done) || index !== members.length) fail('terminal_archive');
  } catch {
    fail('terminal_archive');
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await done;
  }
}

export async function readSubmissions(archive: string, directory: string): Promise<Archive> {
  const stat = statSync(archive);
  if (!stat.isFile() || stat.size > ARCHIVE_MAX_BYTES) fail('terminal_archive');
  const listing = runCommand('tar', ['--list', '--verbose', '--gzip', '--numeric-owner', '--full-time', '--utc',
    '--quoting-style=c', '--file', archive], { maxBuffer: 16 * 1024 * 1024, code: 'terminal_archive' }).toString('utf8');
  const rejected = new Map<string, number>();
  const rejectedPaths: Archive['rejectedPaths'] = [];
  const ignore = (reason: string, raw: string) => {
    rejected.set(reason, (rejected.get(reason) ?? 0) + 1);
    rejectedPaths.push({ reason, raw });
  };
  const members: Member[] = [];
  const seenNames = new Map<string, number>();
  let considered = 0;
  for (const line of listing.split('\n')) {
    if (line === '') continue;
    const parsed = LISTED.exec(line);
    if (parsed?.[3] === undefined) fail('terminal_archive');
    const path = parsed[3];
    // The repository contains many unrelated files. Only would-be submission
    // JSON entries count as feed records, including rejected nested entries.
    if (!path.includes('/leaderboard/submissions/') || !path.endsWith('.json')) continue;
    if (++considered > SUBMISSION_MAX_FILES) fail('terminal_file_limit');
    const direct = DIRECT.exec(path);
    const name = direct?.[2];
    if (direct === null || name === undefined || direct[1] === '.' || direct[1] === '..') {
      ignore('archive_path', path);
      continue;
    }
    seenNames.set(name, (seenNames.get(name) ?? 0) + 1);
    if (parsed[1] !== '-') {
      ignore('archive_not_regular', path);
      continue;
    }
    const size = Number(parsed[2]);
    if (!Number.isSafeInteger(size) || size > SUBMISSION_MAX_BYTES) {
      ignore('archive_file_limit', path);
      continue;
    }
    members.push({ path, name, size });
  }
  const selected = members.filter(row => {
    if (seenNames.get(row.name) === 1) return true;
    ignore('archive_duplicate_path', row.path);
    return false;
  });
  // -O produces bytes in archive order, regardless of the order of -T entries.
  await extract(archive, directory, selected);
  function* files(): Iterable<Submission> {
    for (const { name } of selected) yield { name, bytes: readFileSync(join(directory, name)) };
  }
  return { files: files(), rejected, rejectedPaths };
}

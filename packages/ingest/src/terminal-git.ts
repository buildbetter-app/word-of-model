import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { SUBMISSION_MAX_BYTES, SUBMISSION_MAX_FILES, type Archive } from './archive.ts';
import { ARCHIVE_MAX_BYTES, readTerminalRevision, runCommand, TERMINAL_GIT_URL, TIMEOUT_MS } from './sources.ts';
import { fail, IngestError } from './shared.ts';
import type { Submission } from './terminal-bench.ts';

const LIST_MAX_BYTES = 16 * 1024 * 1024;
const SUBMISSION_PATH = 'leaderboard/submissions';
const ENTRY = /^(\d{6}) (blob|commit) ([0-9a-f]{40})\t([\s\S]+)$/;
const DIRECT = /^[^/\\"\x00-\x1f\x7f]+\.json$/;

function packet(line: string): string {
  return (Buffer.byteLength(line) + 4).toString(16).padStart(4, '0') + line;
}

// Git protocol v2 fetch replies frame pack bytes in sideband channel 1. The
// shallow boundary is optional for blob requests. Git checks the pack and
// resolves object IDs locally after we have checked the framing and byte limit.
function unpackResponse(body: Buffer, shallow?: string): Buffer {
  const bytes = Buffer.allocUnsafe(body.length);
  let length = 0;
  let pack = false;
  let ending = '';
  for (let offset = 0; offset < body.length;) {
    const prefix = body.toString('latin1', offset, offset + 4);
    if (!/^[0-9a-f]{4}$/.test(prefix)) fail('terminal_git');
    const size = Number.parseInt(prefix, 16);
    if (size === 0 || size === 2) {
      if (offset + 4 !== body.length || !pack) fail('terminal_git');
      return bytes.subarray(0, length);
    }
    if (size === 1 && !pack && ending === 'shallow') {
      offset += 4;
      ending = 'delimiter';
      continue;
    }
    if (size < 5 || size > 65520 || offset + size > body.length) fail('terminal_git');
    const payload = body.subarray(offset + 4, offset + size);
    offset += size;
    if (pack) {
      if (payload[0] !== 1) fail('terminal_git');
      length += payload.copy(bytes, length, 1);
    } else {
      const line = payload.toString('latin1');
      if (line === 'packfile\n' && (ending === 'delimiter' || (ending === '' && shallow === undefined))) pack = true;
      else if (ending === '' && shallow !== undefined && line === 'shallow-info\n') ending = 'shallow-info';
      else if (ending === 'shallow-info' && (line === `shallow ${shallow}` || line === `shallow ${shallow}\n`)) ending = 'shallow';
      else fail('terminal_git');
    }
  }
  return fail('terminal_git');
}

function readSize(bytes: Buffer, at: number, firstBits: number): [number, number] {
  let next = bytes[at++];
  if (next === undefined) fail('terminal_git');
  let size = next & ((1 << firstBits) - 1);
  let factor = 2 ** firstBits;
  while (next >= 128) {
    next = bytes[at++];
    if (next === undefined || factor > ARCHIVE_MAX_BYTES) fail('terminal_git');
    size += (next & 127) * factor;
    factor *= 128;
  }
  return [size, at];
}

// A small compressed pack can declare huge objects or delta results. Check
// the inflated size before handing it to Git, which verifies the hashes and
// applies deltas. bytesWritten on the inflater counts one zlib stream.
function checkPackSize(pack: Buffer, remaining: number, stop: number): number {
  const end = pack.length - 20; // SHA-1 pack trailer.
  if (end < 12 || pack.toString('latin1', 0, 4) !== 'PACK' || ![2, 3].includes(pack.readUInt32BE(4))) fail('terminal_git');
  const count = pack.readUInt32BE(8);
  let offset = 12;
  let expanded = 0;
  for (let object = 0; object < count; object++) {
    if (performance.now() >= stop) fail('terminal_git');
    const type = ((pack[offset] ?? 0) >> 4) & 7;
    if (![1, 2, 3, 4, 6, 7].includes(type)) fail('terminal_git');
    const [size, payload] = readSize(pack, offset, 4);
    offset = type === 6 ? readSize(pack, payload, 7)[1] : payload + (type === 7 ? 20 : 0);
    if (offset >= end) fail('terminal_git');
    expanded += size;
    if (expanded > remaining) fail('download_limit');
    try {
      const inflated = inflateSync(pack.subarray(offset, end), { info: true, maxOutputLength: Math.max(size, 1) }) as
        unknown as { buffer: Buffer; engine: { bytesWritten: number } };
      const { buffer, engine } = inflated;
      if (buffer.length !== size || engine.bytesWritten <= 0) fail('terminal_git');
      offset += engine.bytesWritten;
      if (type === 6 || type === 7) {
        const [, target] = readSize(buffer, 0, 7);
        expanded += readSize(buffer, target, 7)[0];
        if (expanded > remaining) fail('download_limit');
      }
    } catch (error) {
      if (error instanceof IngestError) throw error;
      fail('terminal_git');
    }
  }
  if (offset !== end) fail('terminal_git');
  return expanded;
}

async function fetchPack(args: string[], remaining: number, signal: AbortSignal, fetcher: typeof fetch): Promise<Buffer> {
  const body = packet('command=fetch\n') + '0001' + ['no-progress', ...args, 'done'].map(arg => packet(`${arg}\n`)).join('') + '0000';
  try {
    const response = await fetcher(`${TERMINAL_GIT_URL}/git-upload-pack`, {
      method: 'POST', body, redirect: 'error', signal,
      headers: { 'git-protocol': 'version=2', 'content-type': 'application/x-git-upload-pack-request', 'accept-encoding': 'identity' },
    });
    const encoding = response.headers.get('content-encoding');
    if (response.status !== 200 || response.redirected || response.body === null ||
        response.headers.get('content-type') !== 'application/x-git-upload-pack-result' ||
        (encoding !== null && encoding !== 'identity')) {
      void response.body?.cancel().catch(() => undefined);
      fail('download_failed');
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      if (Number(response.headers.get('content-length')) > remaining) fail('download_limit');
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return Buffer.concat(chunks, size);
        size += chunk.value.byteLength;
        if (size > remaining) fail('download_limit');
        chunks.push(chunk.value);
      }
    } finally {
      void reader.cancel().catch(() => undefined);
    }
  } catch (error) {
    if (error instanceof IngestError) throw error;
    return fail('download_failed');
  }
}

/** Read the pinned Git tree without checking it out or fetching unrelated file contents. */
export async function readGitSubmissions(revision: string, cwd: string, directory: string, fetcher = fetch): Promise<Archive> {
  if (readTerminalRevision(revision) !== revision) fail('terminal_revision');
  const stop = performance.now() + TIMEOUT_MS;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let expanded = 0;
  function git(args: string[], maxBuffer = LIST_MAX_BYTES, input?: Buffer): Buffer {
    const timeout = Math.floor(stop - performance.now());
    if (timeout <= 0) fail('terminal_git');
    return runCommand('git', args, { cwd, maxBuffer, input, timeout, code: 'terminal_git' });
  }
  function index(body: Buffer, shallow?: string): void {
    const pack = unpackResponse(body, shallow);
    expanded += checkPackSize(pack, ARCHIVE_MAX_BYTES - expanded, stop);
    // A blobless pack deliberately omits any .gitattributes blobs.
    git(['index-pack', '--stdin', `--max-input-size=${ARCHIVE_MAX_BYTES}`,
      '--fsck-objects=gitattributesMissing=ignore'], 4096, pack);
  }
  function listObjects(): string[] {
    return git(['cat-file', '--batch-all-objects', '--batch-check=%(objecttype) %(objectname)'])
      .toString('latin1').trimEnd().split('\n');
  }

  git(['init', '--quiet', '--bare', '--object-format=sha1', '--template=', '.'], 4096);
  const metadata = await fetchPack(['deepen 1', 'filter blob:none', `want ${revision}`], ARCHIVE_MAX_BYTES, signal, fetcher);
  index(metadata, revision);
  const objects = listObjects();
  if (!objects.includes(`commit ${revision}`) || objects.some(row => row !== `commit ${revision}` && !row.startsWith('tree '))) {
    fail('terminal_git');
  }

  const listing = git(['ls-tree', '-rz', `${revision}:${SUBMISSION_PATH}`]);
  const rejected = new Map<string, number>();
  const rejectedPaths: Archive['rejectedPaths'] = [];
  const reject = (reason: string, name: string) => {
    rejected.set(reason, (rejected.get(reason) ?? 0) + 1);
    rejectedPaths.push({ reason, raw: `${SUBMISSION_PATH}/${name}` });
  };
  const selected = new Map<string, string>();
  let considered = 0;
  for (const row of new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(listing).split('\0')) {
    if (row === '') continue;
    const entry = ENTRY.exec(row);
    const [, mode, type, oid, name] = entry ?? [];
    if (oid === undefined || name === undefined) fail('terminal_git');
    if (!name.endsWith('.json')) continue;
    if (++considered > SUBMISSION_MAX_FILES) fail('terminal_file_limit');
    if (!DIRECT.test(name)) reject('archive_path', name);
    else if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) reject('archive_not_regular', name);
    else {
      if (selected.has(name)) fail('terminal_git');
      selected.set(name, oid);
    }
  }

  const wanted = new Set(selected.values());
  if (wanted.size > 0) {
    const blobs = await fetchPack([...wanted].map(oid => `want ${oid}`), ARCHIVE_MAX_BYTES - metadata.length, signal, fetcher);
    index(blobs);
    const expected = new Set([...objects, ...[...wanted].map(oid => `blob ${oid}`)]);
    const actual = listObjects();
    if (actual.length !== expected.size || actual.some(row => !expected.has(row))) fail('terminal_git');
  }

  mkdirSync(directory, { mode: 0o700 });
  const files: Submission[] = [];
  let extracted = 0;
  for (const [name, oid] of selected) {
    const size = Number(git(['cat-file', '-s', oid], 64).toString('latin1').trim());
    if (!Number.isSafeInteger(size) || size < 0) fail('terminal_git');
    if (size > SUBMISSION_MAX_BYTES) {
      reject('archive_file_limit', name);
      continue;
    }
    extracted += size;
    if (extracted > ARCHIVE_MAX_BYTES) fail('download_limit');
    const bytes = git(['cat-file', 'blob', oid], SUBMISSION_MAX_BYTES);
    if (bytes.length !== size) fail('terminal_git');
    writeFileSync(join(directory, name), bytes, { flag: 'wx', mode: 0o600 });
    files.push({ name, bytes });
  }
  return { files, rejected, rejectedPaths };
}

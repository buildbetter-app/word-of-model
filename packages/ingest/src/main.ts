import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseSnapshot } from '@wom/catalog';
import { ErrorBody, IsoDate, parseOutput } from '@wom/contract';
import { readSubmissions } from './archive.ts';
import { collectModelFacts, decodeModelFeed, proposeModels } from './models-dev.ts';
import { REGISTRY_FILES, checkAppendOnly, checkSnapshotRegistry, validateRegistry, type Registry } from './registry.ts';
import { makeReport } from './report.ts';
import { assembleSnapshot, nextVersion, substantiveChange } from './snapshot.ts';
import { ARCHIVE_MAX_BYTES, MODELS_DEV_URL, MODELS_MAX_BYTES, download, readTerminalRevision, resolveTerminalRevision, runCommand } from './sources.ts';
import { IngestError, decodeJson, fail, jsonText, sha256, type IngestCode } from './shared.ts';
import { collectTerminalResults } from './terminal-bench.ts';
import { readGitSubmissions } from './terminal-git.ts';

const registryPath = (name: (typeof REGISTRY_FILES)[number]): string => `catalog/registry/${name}.json`;

function decode(bytes: Uint8Array, code: IngestCode): unknown {
  try { return decodeJson(bytes); } catch { fail(code); }
}

function loadRegistry(root: string): { registry: Registry; revision: string } {
  const entries: [string, unknown][] = [];
  const revisions: Buffer[] = [];
  for (const name of REGISTRY_FILES) {
    let bytes: Buffer;
    try { bytes = readFileSync(join(root, registryPath(name))); } catch { fail('registry_shape'); }
    entries.push([name, decode(bytes, 'registry_shape')]);
    revisions.push(Buffer.from(`${name}:${bytes.length}:`), bytes);
  }
  return { registry: validateRegistry(Object.fromEntries(entries)), revision: sha256(Buffer.concat(revisions)) };
}

function baseRegistry(root: string): Registry | null {
  const maxBuffer = 4 * 1024 * 1024;
  const code = 'registry_base';
  const options = { cwd: root, maxBuffer, code } as const;
  const origin = 'refs/remotes/origin/main';
  runCommand('git', ['show-ref', '--verify', '--quiet', origin], { ...options, code: 'registry_base_missing' });
  const paths = new Set(runCommand('git', ['ls-tree', '-rz', '--name-only', origin, '--', 'catalog/registry/'], options)
    .toString('utf8').split('\0').filter(Boolean));
  if (!REGISTRY_FILES.some(name => paths.has(registryPath(name)))) return null;
  const entries = REGISTRY_FILES.map(name => {
    const path = registryPath(name);
    if (!paths.has(path)) fail(code);
    const bytes = runCommand('git', ['show', '--no-ext-diff', '--no-textconv', `${origin}:${path}`], options);
    return [name, decode(bytes, code)];
  });
  return validateRegistry(Object.fromEntries(entries));
}

function writeAtomic(path: string, contents: string, mode = 0o644): void {
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, '.staged-'));
  try {
    const temporary = join(directory, 'output');
    writeFileSync(temporary, contents, { mode, flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function readLocal(path: string, cap: number, code: IngestCode): Buffer {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > cap) fail(code);
  const bytes = readFileSync(path);
  if (bytes.byteLength > cap) fail(code);
  return bytes;
}

function snapshotAt(path: string): unknown {
  try { return decode(readFileSync(path), 'snapshot_schema'); } catch { fail('snapshot_schema'); }
}

export async function run(args: string[], root = process.cwd()): Promise<unknown> {
  const [command, option, value] = args;
  if (!['check', 'propose', 'refresh'].some(name => name === command) ||
      (args.length !== 1 && !(command !== 'check' && args.length === 3 && option === '--offline' && value !== undefined))) {
    fail('invalid_command');
  }
  const offline = value === undefined ? undefined : resolve(root, value);
  const snapshotPath = join(root, 'catalog', 'snapshot.json');
  const cache = join(root, '.cache', 'wom');
  const { registry, revision } = loadRegistry(root);
  if (command === 'check') {
    const before = baseRegistry(root);
    if (before !== null) checkAppendOnly(before, registry);
    const snapshot = checkSnapshotRegistry(snapshotAt(snapshotPath), registry);
    return { valid: true, catalog_version: snapshot.catalog_version, models: snapshot.models.length, results: snapshot.results.length };
  }
  const scratch = mkdtempSync(join(tmpdir(), 'wom-ingest-'));
  try {
    const modelsDirectory = join(scratch, 'models-dev');
    mkdirSync(modelsDirectory);
    const modelsPath = join(modelsDirectory, 'api.json');
    if (offline === undefined) await download(MODELS_DEV_URL, modelsPath, MODELS_MAX_BYTES);
    const modelBytes = readLocal(offline === undefined ? modelsPath : join(offline, 'models-dev.json'), MODELS_MAX_BYTES, 'download_limit');
    const feed = decodeModelFeed(modelBytes);
    const proposals = proposeModels(feed, registry);
    if (command === 'propose') {
      writeAtomic(join(cache, 'proposals.json'), jsonText(proposals.candidates));
      return { new_candidates: proposals.candidates.length };
    }

    // The first live build begins with the foundation's clean synthetic snapshot.
    // It has no real registry membership, and is replaced only after a complete build.
    const previous = parsePrevious(snapshotAt(snapshotPath));
    const models = collectModelFacts(feed, registry, previous);
    const terminalDirectory = join(scratch, 'terminal-bench');
    mkdirSync(terminalDirectory);
    const terminalRevision = offline === undefined ? resolveTerminalRevision(terminalDirectory) :
      readTerminalRevision(readLocal(join(offline, 'terminal-bench.revision'), 128, 'terminal_revision').toString('utf8'));
    const archive = join(terminalDirectory, 'submissions.tar.gz');
    if (offline !== undefined) {
      const source = join(offline, 'terminal-bench.tar.gz');
      const stat = lstatSync(source);
      if (!stat.isFile() || stat.size > ARCHIVE_MAX_BYTES) fail('terminal_archive');
      copyFileSync(source, archive);
    }
    const rawCache = join(cache, 'raw', 'terminal-bench');
    mkdirSync(rawCache, { recursive: true });
    const rawStage = mkdtempSync(join(rawCache, '.staged-'));
    try {
      const directory = join(rawStage, 'submissions');
      const extracted = offline === undefined ? await readGitSubmissions(terminalRevision, terminalDirectory, directory) :
        await readSubmissions(archive, directory);
      const terminal = collectTerminalResults(extracted.files, registry, extracted);
      const day = IsoDate.safeParse(new Date().toISOString().slice(0, 10));
      if (!day.success) fail('internal');
      const snapshot = assembleSnapshot({ registry, previous, day: day.data, revisions: {
        registry: revision, 'models-dev': sha256(modelBytes), 'terminal-bench': terminalRevision,
      } }, models, terminal);
      const changed = substantiveChange(previous, snapshot);
      if (changed) snapshot.catalog_version = nextVersion(previous.catalog_version, day.data);
      const publication = makeReport({ changed, previous, next: snapshot, models, terminal, proposals });
      try {
        renameSync(directory, join(rawCache, terminalRevision));
      } catch (error) {
        // The same revision can be refreshed twice; it is never read as input.
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST' && code !== 'ENOTEMPTY') throw error;
      }
      writeAtomic(join(cache, 'refresh-summary.md'), publication.summary);
      writeAtomic(join(cache, 'refresh-public-report.json'), publication.publicReport);
      if (process.env.GITHUB_ACTIONS !== 'true') writeAtomic(join(cache, 'refresh-report.json'), publication.report, 0o600);
      if (changed) writeAtomic(snapshotPath, jsonText(snapshot));
      return { changed, new_candidates: publication.newCandidates, catalog_version: snapshot.catalog_version,
        models: snapshot.models.length, results: snapshot.results.length };
    } finally {
      rmSync(rawStage, { recursive: true, force: true });
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function parsePrevious(input: unknown) {
  try { return parseSnapshot(input); } catch { fail('snapshot_schema'); }
}

if (import.meta.main) {
  try {
    process.stdout.write(`${JSON.stringify(await run(process.argv.slice(2)))}\n`);
  } catch (error) {
    // Maintenance reason codes are local; no dependency exception or input text leaves this boundary.
    const body = parseOutput(ErrorBody, { error: error instanceof IngestError && error.code === 'invalid_command' ? 'invalid_request' : 'internal' });
    process.stderr.write(`${JSON.stringify({ ...body, reason: error instanceof IngestError ? error.code : 'internal' })}\n`);
    process.exitCode = body.error === 'invalid_request' ? 2 : 1;
  }
}

import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseSnapshot } from '@wom/catalog';
import { ErrorBody, IsoDate, parseOutput } from '@wom/contract';
import type { Snapshot } from '@wom/contract';
import { readSubmissions } from './archive.ts';
import { collectModelFacts, decodeModelFeed, proposeModels } from './models-dev.ts';
import { REGISTRY_FILES, checkAppendOnly, checkSnapshotRegistry, extendsRegistry, validateRegistry, type Registry } from './registry.ts';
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

function readRegistry(read: (path: string) => Buffer, code: IngestCode): { registry: Registry; revision: string } {
  const entries: [string, unknown][] = [];
  const revisions: Buffer[] = [];
  for (const name of REGISTRY_FILES) {
    let bytes: Buffer;
    try { bytes = read(registryPath(name)); } catch { fail(code); }
    entries.push([name, decode(bytes, code)]);
    revisions.push(Buffer.from(`${name}:${bytes.length}:`), bytes);
  }
  return { registry: validateRegistry(Object.fromEntries(entries)), revision: sha256(Buffer.concat(revisions)) };
}

const mainRef = 'refs/remotes/origin/main';
function gitRead(root: string, args: string[], code: IngestCode = 'registry_base'): Buffer {
  return runCommand('git', args, { cwd: root, maxBuffer: 4 * 1024 * 1024, code });
}

function committedFile(root: string, ref: string, path: string): Buffer {
  return gitRead(root, ['show', '--no-ext-diff', '--no-textconv', `${ref}:${path}`]);
}

function baseRegistry(root: string): Registry | null {
  gitRead(root, ['show-ref', '--verify', '--quiet', mainRef], 'registry_base_missing');
  const paths = gitRead(root, ['ls-tree', '-rz', '--name-only', mainRef, '--', 'catalog/registry/']);
  if (paths.length === 0) return null;
  return readRegistry(path => committedFile(root, mainRef, path), 'registry_base').registry;
}

function checkCommitted(root: string, bytes: Buffer, input: unknown, current: ReturnType<typeof readRegistry>): Snapshot {
  try {
    return checkSnapshotRegistry(input, current.registry, current.revision);
  } catch (error) {
    if (!(error instanceof IngestError) || error.code !== 'snapshot_registry' ||
        !bytes.equals(committedFile(root, mainRef, 'catalog/snapshot.json'))) throw error;
    const commit = gitRead(root, ['log', '-1', '--format=%H', mainRef, '--', 'catalog/snapshot.json']).toString('utf8').trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) fail('registry_base');
    const published = readRegistry(path => committedFile(root, commit, path), 'registry_base');
    if (!extendsRegistry(published.registry, current.registry)) throw error;
    return checkSnapshotRegistry(input, published.registry, published.revision);
  }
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
  const current = readRegistry(path => readFileSync(join(root, path)), 'registry_shape');
  const { registry, revision } = current;
  if (command === 'check') {
    const before = baseRegistry(root);
    if (before !== null) checkAppendOnly(before, registry);
    const bytes = readFileSync(snapshotPath);
    const snapshot = checkCommitted(root, bytes, decode(bytes, 'snapshot_schema'), current);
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

    // Use the committed snapshot as the facts and version baseline for this refresh.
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
      writeAtomic(join(cache, 'candidate-summary.json'), publication.candidateSummary);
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

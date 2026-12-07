import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Registered, ReviewsOutput, Snapshot, SubmitOutput } from '@wom/contract';
import { Child, childEnv } from '../support/process.ts';
import { checkDistribution } from './distribution.ts';
import { publishRefresh } from './refresh-publish.ts';
import type { PullHead, RefreshGitHub } from './refresh-publish.ts';
import { ROOT, REAL_BUNDLE } from '../support/transcript.ts';

const scratch = mkdtempSync(join(tmpdir(), 'wom-shipping-'));
function command(cwd: string, program: string, ...args: string[]) {
  const result = spawnSync(program, args, { cwd, encoding: 'utf8', timeout: 20_000 });
  if (result.error !== undefined) throw result.error;
  return result;
}

async function checkPullReuse(): Promise<void> {
  const preferred = 'bot/catalog-refresh-012345abcdef';
  const repository = 'sample/word-of-model';
  const base = 'a'.repeat(40);
  const tree = 'b'.repeat(40);
  const head = 'c'.repeat(40);
  const signature = { isValid: true, wasSignedByGitHub: true };
  const bot = 'github-actions[bot]';
  const commit = { oid: head, tree: { oid: tree }, author: { email: '41898282+github-actions[bot]@users.noreply.github.com' }, signature };
  const existing = { number: 1, branch: preferred, repository, sha: head, openedBy: bot };
  const candidate = { preferred, repository, base, tree, attempt: '123-1', snapshot: Buffer.from('{}'), body: 'Catalog refresh' };
  const replacement = preferred + '-123-1';
  const older = { ...existing, number: 2, branch: 'bot/catalog-refresh-ffffffffffff' };
  const unrelated = { ...older, number: 3, branch: 'feature/review' };
  const cases: { name: string; pull: PullHead; details: typeof commit; reuse: boolean }[] = [
    { name: 'valid', pull: existing, details: commit, reuse: true },
    { name: 'valid replacement', pull: { ...existing, branch: replacement }, details: commit, reuse: true },
    { name: 'foreign repository', pull: { ...existing, repository: 'fork/word-of-model' }, details: commit, reuse: false },
    { name: 'wrong tree', pull: existing, details: { ...commit, tree: { oid: 'd'.repeat(40) } }, reuse: false },
    { name: 'wrong author', pull: existing, details: { ...commit, author: { email: 'synthetic-author@example.invalid' } }, reuse: false },
    { name: 'unverified author', pull: existing, details: { ...commit, signature: { ...signature, isValid: false } }, reuse: false },
    { name: 'signature not issued by GitHub', pull: existing, details: { ...commit, signature: { ...signature, wasSignedByGitHub: false } }, reuse: false },
    { name: 'stale commit response', pull: existing, details: { ...commit, oid: 'e'.repeat(40) }, reuse: false },
  ];
  for (const { name, pull, details, reuse } of cases) {
    const writes: string[] = [];
    const github: RefreshGitHub = {
      async openPulls() { return [pull, older, unrelated]; },
      async commit() {
        assert.equal(pull.repository, repository, 'Never query a fork commit');
        return details;
      },
      async hasBranch() { assert.fail('The listed PR occupies the digest branch'); },
      async createBranch(branch, sha) {
        assert.deepEqual([branch, sha], [replacement, base]);
        writes.push('fresh-ref');
      },
      async commitSnapshot(branch, sha, bytes) {
        assert.deepEqual([branch, sha, bytes], [replacement, base, candidate.snapshot]);
        writes.push('snapshot-commit');
        return commit;
      },
      async openPull(branch, body) {
        assert.deepEqual([branch, body], [replacement, candidate.body]);
        writes.push('new-pr');
        return 4;
      },
      async supersede(number) { writes.push(`close-${number}`); },
    };
    await publishRefresh(candidate, github);
    assert.deepEqual(writes, reuse ? ['close-2'] : ['fresh-ref', 'snapshot-commit', 'new-pr', 'close-1', 'close-2'], name);
  }
  console.log('PASS refresh PR reuse checks repository, tree and GitHub-verified workflow authorship before replacing mismatches');
}

async function checkAdminDocs(root: string): Promise<void> {
  mkdirSync(join(root, 'dist'), { recursive: true });
  copyFileSync(REAL_BUNDLE, join(root, 'dist', 'wom.mjs'));
  chmodSync(join(root, 'dist', 'wom.mjs'), 0o755);
  symlinkSync('dist/wom.mjs', join(root, 'wom'));
  mkdirSync(join(root, 'wom-data'), { mode: 0o700 });
  const home = join(root, 'home');
  mkdirSync(home, { mode: 0o700 });
  const child = new Child(process.execPath, ['dist/wom.mjs', 'serve', '--host', '127.0.0.1', '--port', '0',
    '--db', './wom-data/wom.sqlite'], root, childEnv(home));
  let reporterId = '';
  let reporterToken = '';
  let reviewId = '';
  let reviewPath = '';
  try {
    const { port } = JSON.parse(await child.line(0)) as { port: number };
    assert(Number.isInteger(port) && port > 0 && port <= 65_535);
    const origin = `http://127.0.0.1:${port}`;
    for (const file of ['README.md', 'docs/spec.md', 'docs/self-hosting.md']) {
      const doc = readFileSync(join(ROOT, file), 'utf8');
      const lines = doc.split('\n').filter(line => /^(?:wom|node dist\/wom\.mjs) admin /.test(line));
      assert.equal(lines.length, file === 'docs/self-hosting.md' ? 8 : 1);
      for (const line of lines) {
        const args = line.split(' #')[0]!.trim().split(/\s+/).slice(line.startsWith('wom ') ? 1 : 2);
        assert.deepEqual(args.slice(0, 3), ['admin', '--db', './wom-data/wom.sqlite']);
        assert(args.every(arg => /^[a-z0-9./-]+$/.test(arg) || ['"$reporter_id"', '"$review_id"'].includes(arg)));
        const result = spawnSync('bash', ['--noprofile', '--norc', '-c', line], {
          cwd: root, encoding: 'utf8', timeout: 20_000,
          env: childEnv(home, { PATH: [root, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter), reporter_id: reporterId, review_id: reviewId }),
        });
        if (result.error !== undefined) throw result.error;
        assert.equal(result.status, 0);
        assert.equal(result.stderr, '');
        const value = JSON.parse(result.stdout);
        if (Object.hasOwn(value, 'invite_code') && file === 'docs/self-hosting.md') {
          const response = await fetch(origin + '/v1/reporters', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ invite_code: value.invite_code }),
          });
          assert.equal(response.status, 201);
          ({ reporter_id: reporterId, token: reporterToken } = Registered.parse(await response.json()));
          const snapshot = Snapshot.parse(await (await fetch(origin + '/v1/snapshot')).json());
          const [subject, reviewer] = snapshot.models;
          const harness = snapshot.harnesses[0];
          assert(subject && reviewer && harness);
          const review = await fetch(origin + '/v1/reviews', {
            method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${reporterToken}` },
            body: JSON.stringify({
              subject: { model_id: subject.id, harness_id: harness.id, effort: 'default' },
              reviewer: { model_id: reviewer.id, harness_id: harness.id, effort: 'default' },
              relationship: 'reviewed_its_work', task_type: 'analysis', interactions: 1, overall: 4,
              behaviors: {}, traits: [], reasoning: 'The model explained the checks and clearly described what it had observed.',
            }),
          });
          assert.equal(review.status, 201);
          reviewId = SubmitOutput.parse(await review.json()).review_id;
          reviewPath = `${origin}/v1/reviews?model=${encodeURIComponent(subject.id)}`;
        }
        if (args[3] === 'hide-review' || args[3] === 'unhide-review') {
          const page = ReviewsOutput.parse(await (await fetch(reviewPath)).json());
          assert.equal(page.reviews.some(row => row.review_id === reviewId), args[3] === 'unhide-review');
        }
        if (args[4] === 'list' && args[3] === 'reporter') assert(value.some((row: { reporter_id: string }) => row.reporter_id === reporterId));
      }
    }
    const backup = new DatabaseSync(join(root, 'wom-data', 'wom-backup.sqlite'), { readOnly: true });
    try {
      assert.deepEqual({ ...backup.prepare('SELECT revoked, group_slug FROM reporters WHERE id = ?').get(reporterId) },
        { revoked: 1, group_slug: 'review-team' });
    } finally { backup.close(); }
    const revoked = await fetch(origin + '/v1/reporters/me', { headers: { authorization: `Bearer ${reporterToken}` } });
    assert.equal(revoked.status, 403);
    assert.deepEqual(await revoked.json(), { error: 'reporter_revoked' });
    assert(!existsSync(join(root, 'wom.sqlite')));
  } finally {
    const stopped = await child.stop();
    assert.equal(stopped.stderr, '');
  }
  console.log('PASS documented admin commands use the running database and back up the revoked reporter');
}

try {
  checkDistribution(ROOT);
  const release = join(scratch, 'release');
  mkdirSync(join(release, 'dist'), { recursive: true });
  copyFileSync(REAL_BUNDLE, join(release, 'dist', 'wom.mjs'));
  for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md']) copyFileSync(join(ROOT, name), join(release, name));
  const version = command(release, process.execPath, 'dist/wom.mjs', '--version');
  assert.equal(version.status, 0);
  assert.match(version.stdout, /^\d+\.\d+\.\d+\n$/);
  const tag = `v${version.stdout.trim()}`;
  const packageScript = join(ROOT, 'e2e', 'checks', 'release-assets.sh');
  const out = join(release, '.cache', 'wom', 'release-assets');
  const mismatch = command(release, 'bash', packageScript, `${tag}0`);
  assert.equal(mismatch.status, 1);
  assert.equal(mismatch.stderr, 'Release tag must match the built version.\n');
  assert.deepEqual(readdirSync(out), []);
  assert.equal(command(release, 'bash', packageScript, tag).status, 0);
  const tarball = `word-of-model-${version.stdout.trim()}.tgz`;
  assert.deepEqual(readdirSync(out).sort(), ['SHA256SUMS', tarball].sort());
  const hash = createHash('sha256').update(readFileSync(join(out, tarball))).digest('hex');
  assert.equal(readFileSync(join(out, 'SHA256SUMS'), 'utf8'), `${hash}  ${tarball}\n`);
  for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md']) {
    const packed = command(out, 'tar', '-xOf', tarball, `package/${name}`);
    assert.equal(packed.status, 0);
    assert.equal(packed.stdout, readFileSync(join(ROOT, name), 'utf8'));
  }
  const installed = join(scratch, 'installed');
  mkdirSync(installed);
  writeFileSync(join(installed, 'package.json'), '{"private":true}\n');
  const install = command(installed, 'npm', 'install', '--offline', '--no-fund', '--no-audit', '--ignore-scripts',
    '--cache', join(scratch, 'npm-cache'), join(out, tarball));
  assert.equal(install.status, 0, install.stderr);
  const manifest = JSON.parse(command(out, 'tar', '-xOf', tarball, 'package/package.json').stdout) as Record<string, unknown>;
  assert.equal(manifest.name, 'word-of-model');
  assert.equal(manifest.version, version.stdout.trim());
  assert.equal(manifest.license, 'MIT');
  assert.equal(manifest.mcpName, 'io.github.buildbetter-app/word-of-model');
  assert.deepEqual(manifest.bin, { wom: 'wom.mjs', 'word-of-model': 'wom.mjs' });
  assert.deepEqual(manifest.engines, { node: '>=24.15.0' });
  for (const name of ['wom', 'word-of-model']) {
    const bin = command(installed, join(installed, 'node_modules', '.bin', name), '--version');
    assert.equal(bin.status, 0);
    assert.equal(bin.stdout, version.stdout);
  }
  console.log('PASS release tag binding, exact asset set, packaged notices, checksum and installed bin');

  const spec = readFileSync(join(ROOT, 'docs/spec.md'), 'utf8');
  const launch = spec.slice(spec.indexOf('### 8.1 '), spec.indexOf('### 8.2 '));
  const numbers = spec.slice(spec.indexOf('### 10.2 '), spec.indexOf('### 10.3 '));
  assert(launch.includes('`invited`') && launch.includes('`self_registered`') && launch.includes('Both kinds publish immediately.'));
  const audience = numbers.split('\n').find(line => line.startsWith('| S8 '));
  assert(audience?.includes('local operators') && audience.includes('service logs') && audience.includes('Tokens remain owner-only.'));
  const reasoning = numbers.split('\n').find(line => line.startsWith('| S10 '));
  assert(reasoning?.includes('Unverified normalized text'));
  const outputs = spec.split('\n').find(line => line.startsWith('| 20 | Reviews written'));
  assert(outputs?.includes('Public individual rows') && outputs.includes('fixed notice') && outputs.includes('25 rows'));
  console.log('PASS spec states public visibility, the S10 field and the owner and operator audiences');

  const candidate = join(scratch, 'artifact');
  const checkout = join(scratch, 'checkout');
  const source = join(ROOT, 'catalog', 'snapshot.json');
  const dest = join(checkout, 'catalog', 'snapshot.json');
  mkdirSync(candidate);
  mkdirSync(join(checkout, 'catalog'), { recursive: true });
  writeFileSync(dest, 'original');
  const artifact = join(candidate, 'snapshot.json');
  const body = join(scratch, 'body.md');
  const summaryFile = join(candidate, 'candidate-summary.json');
  const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
  const summary = { new_candidates: 1, candidates: [{ length: 13, sha256_prefix: 'abcdef012345', flags: ['no_digit'] }] };
  writeFileSync(summaryFile, json(summary));
  const validate = () => command(checkout, process.execPath, join(ROOT, 'e2e', 'checks', 'refresh-artifact.ts'), candidate, body);
  const rejected = () => {
    const result = validate();
    assert.equal(result.status, 1);
    assert.equal(result.stderr, 'Invalid catalog refresh artifact.\n');
    assert.equal(readFileSync(dest, 'utf8'), 'original');
  };
  symlinkSync(source, artifact);
  rejected();
  rmSync(artifact);
  mkdirSync(artifact);
  rejected();
  rmSync(artifact, { recursive: true });
  copyFileSync(source, artifact);
  const extra = join(candidate, 'unexpected.json');
  writeFileSync(extra, '{}');
  rejected();
  rmSync(extra);
  writeFileSync(artifact, Buffer.alloc(4 * 1024 * 1024 + 1));
  rejected();
  writeFileSync(artifact, '{"catalog_version":"synthetic-marker"}');
  rejected();
  // A schema alone accepts a duplicate key if its final value is valid.
  const committed = readFileSync(source, 'utf8');
  writeFileSync(artifact, '{"catalog_version":"synthetic-marker",' + committed.slice(1));
  rejected();
  copyFileSync(source, artifact);
  for (const malformed of [
    { ...summary, new_candidates: 0 },
    { ...summary, candidates: [{ ...summary.candidates[0], flags: ['synthetic-marker'] }] },
    { ...summary, candidates: [{ ...summary.candidates[0], sha256_prefix: 'synthetic-marker' }] },
    { ...summary, candidates: [{ ...summary.candidates[0], length: 66 }] },
    { ...summary, candidates: [{ ...summary.candidates[0], id: 'synthetic-marker' }] },
  ]) {
    writeFileSync(summaryFile, json(malformed));
    rejected();
  }
  writeFileSync(summaryFile, Buffer.alloc(128 * 1024 + 1));
  rejected();
  rmSync(summaryFile);
  rejected();
  symlinkSync(source, summaryFile);
  rejected();
  rmSync(summaryFile);
  writeFileSync(summaryFile, '{"new_candidates":"synthetic-marker",' + json(summary).slice(1));
  rejected();
  writeFileSync(summaryFile, json(summary));
  const expectBranch = (snapshot: string): string => {
    writeFileSync(artifact, snapshot);
    const result = validate();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(dest, 'utf8'), snapshot);
    const digest = createHash('sha256').update(snapshot).digest('hex');
    assert.equal(result.stdout, `bot/catalog-refresh-${digest.slice(0, 12)}\n`);
    const rendered = readFileSync(body, 'utf8');
    assert(rendered.includes(digest));
    assert(rendered.includes('## New candidates (1)'));
    assert(rendered.includes('- Length 13, SHA-256 prefix `abcdef012345` `no_digit`'));
    assert(!rendered.includes('synthetic-marker'));
    return result.stdout;
  };
  const original = expectBranch(committed);
  const alternate = JSON.parse(committed);
  alternate.sources[0].revision = '0'.repeat(64);
  assert.notEqual(expectBranch(JSON.stringify(alternate, null, 2) + '\n'), original);
  console.log('PASS trusted refresh handoff rejects unsafe files and renders only the validated candidate summary');

  cpSync(join(ROOT, 'catalog', 'registry'), join(checkout, 'catalog', 'registry'), { recursive: true });
  writeFileSync(dest, committed);
  const git = (...args: string[]) => {
    const result = command(checkout, 'git', '-C', checkout, ...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '--quiet');
  git('add', 'catalog');
  const baseline = git('-c', 'user.name=Word of Model fixture', '-c', 'user.email=fixture@users.noreply.github.com',
    'commit-tree', git('write-tree'), '-m', 'Published snapshot fixture');
  git('update-ref', 'refs/remotes/origin/main', baseline);
  const catalogCheck = () => command(checkout, process.execPath, join(ROOT, 'packages', 'ingest', 'src', 'main.ts'), 'check');
  assert.equal(catalogCheck().status, 0);
  const wrong = JSON.parse(committed);
  Object.assign(wrong.harnesses.find((row: { id: string }) => row.id === 'goose'), { vendor: 'openai', kind: 'ide' });
  expectBranch(json(wrong));
  assert.match(catalogCheck().stderr, /"reason":"snapshot_registry"/);

  // Add an identity to a registry-only main commit. The unchanged trusted
  // snapshot is allowed, but a different candidate must publish the full registry.
  writeFileSync(dest, committed);
  const models = join(checkout, 'catalog', 'registry', 'models.json');
  const registry = JSON.parse(readFileSync(models, 'utf8'));
  registry.push({ id: 'zhipuai/zz-fixture-1', aliases: [] });
  writeFileSync(models, json(registry));
  git('add', 'catalog');
  const added = git('-c', 'user.name=Word of Model fixture', '-c', 'user.email=fixture@users.noreply.github.com',
    'commit-tree', git('write-tree'), '-p', baseline, '-m', 'Add a model to the fixture registry');
  git('update-ref', 'refs/remotes/origin/main', added);
  assert.equal(catalogCheck().status, 0);
  expectBranch(json(alternate));
  assert.match(catalogCheck().stderr, /"reason":"snapshot_registry"/);
  console.log('PASS catalog gate rejects contradictory harness metadata and requires complete publication for changed bytes');
  await checkPullReuse();
  await checkAdminDocs(join(scratch, 'operator'));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readSubmissions, SUBMISSION_MAX_BYTES } from '../src/archive.ts';
import { ARCHIVE_MAX_BYTES, download, MODELS_DEV_URL, resolveTerminalRevision, runCommand, TERMINAL_GIT_URL } from '../src/sources.ts';
import { readGitSubmissions } from '../src/terminal-git.ts';
import { collectTerminalResults, type Submission } from '../src/terminal-bench.ts';
import { collectModelFacts } from '../src/models-dev.ts';
import { assembleSnapshot } from '../src/snapshot.ts';
import { validateRegistry } from '../src/registry.ts';
import { COMMIT, DAY, MARKER, feed, file, prior, registryInput, submission } from './fixtures.ts';

const registry = () => validateRegistry(registryInput());
const collect = (files: Submission[]) => collectTerminalResults(files, registry());
const withFilter = (patch: Record<string, unknown>) => {
  const raw = submission();
  return { ...raw, source_filter: { ...raw.source_filter, ...patch } };
};
const withMetrics = (patch: Record<string, unknown>) => {
  const raw = submission();
  return { ...raw, metrics: { ...raw.metrics, ...patch } };
};

test('T1 — git, HTTP, byte limit and tar failures abort', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wom-terminal-test-'));
  try {
    assert.throws(() => resolveTerminalRevision(dir, () => { throw new Error(MARKER); }), { code: 'terminal_revision' });
    assert.throws(() => resolveTerminalRevision(dir, () => Buffer.from('not-a-revision')), { code: 'terminal_revision' });
    const url = MODELS_DEV_URL;
    await assert.rejects(download(url, join(dir, 'not-found'), 16, async () => new Response('', { status: 503 })),
      { code: 'download_failed' });
    await assert.rejects(download(url, join(dir, 'too-big'), 16, async () => new Response('', { headers: { 'content-length': '17' } })),
      { code: 'download_limit' });
    const archive = join(dir, 'invalid.tar.gz');
    writeFileSync(archive, MARKER);
    await assert.rejects(readSubmissions(archive, join(dir, 'extracted')), { code: 'terminal_archive' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('T2 — safe tar extraction filters by path, type and size, with a hard entry cap', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wom-archive-test-'));
  try {
    const leaderboard = join(dir, 'public', 'leaderboard');
    const submissions = join(leaderboard, 'submissions');
    mkdirSync(join(submissions, 'nested'), { recursive: true });
    writeFileSync(join(submissions, 'good.json'), '{}');
    writeFileSync(join(submissions, 'large.json'), Buffer.alloc(SUBMISSION_MAX_BYTES + 1));
    writeFileSync(join(leaderboard, 'outside.json'), '{}');
    writeFileSync(join(submissions, 'nested', 'not-direct.json'), '{}');
    symlinkSync('good.json', join(submissions, 'link.json'));
    const archive = join(dir, 'submissions.tar.gz');
    const pack = () => assert.equal(spawnSync('tar', ['-czf', archive, '-C', dir, 'public']).status, 0);
    pack();
    const parsed = await readSubmissions(archive, join(dir, 'extracted'));
    assert.deepEqual([...parsed.files].map(row => row.name), ['good.json']);
    assert.equal(parsed.rejected.get('archive_path'), 1);
    assert.equal(parsed.rejected.get('archive_not_regular'), 1);
    assert.equal(parsed.rejected.get('archive_file_limit'), 1);
    for (let i = 0; i <= 2000; i++) writeFileSync(join(submissions, `entry-${i}.json`), '{}');
    pack();
    await assert.rejects(readSubmissions(archive, join(dir, 'capped')), { code: 'terminal_file_limit' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('T1/T2 — Git transport pins the tree and requests only direct regular JSON blobs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wom-git-test-'));
  try {
    const source = join(dir, 'source');
    mkdirSync(source);
    const git = (args: string[], input?: Buffer | string) => runCommand('git', args, {
      cwd: source, input, maxBuffer: SUBMISSION_MAX_BYTES * 2, code: 'terminal_git',
    });
    git(['init', '--quiet', '--bare', '--object-format=sha1', '--template=', '.']);
    const blob = (data: string | Buffer) => git(['hash-object', '-w', '--stdin'], data).toString('ascii').trim();
    const tree = (entries: string[]) => git(['mktree'], `${entries.join('\n')}\n`).toString('ascii').trim();
    const good = blob('{}');
    const oversized = blob(Buffer.alloc(SUBMISSION_MAX_BYTES + 1));
    const excluded = blob(MARKER);
    const nested = tree([`100644 blob ${excluded}\tnested.json`]);
    const submissions = tree([`100644 blob ${good}\tgood.json`, `100644 blob ${oversized}\tlarge.json`,
      `120000 blob ${excluded}\tlink.json`, `040000 tree ${nested}\tnested`]);
    const leaderboard = tree([`040000 tree ${submissions}\tsubmissions`, `100644 blob ${excluded}\toutside.json`]);
    const root = tree([`040000 tree ${leaderboard}\tleaderboard`]);
    const commit = git(['-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid',
      'commit-tree', root, '-m', 'Synthetic submissions']).toString('ascii').trim();
    const pack = (ids: string[]) => git(['pack-objects', '--stdout'], `${ids.join('\n')}\n`);
    const pkt = (data: Buffer) => Buffer.concat([Buffer.from((data.length + 4).toString(16).padStart(4, '0')), data]);
    const response = (data: Buffer, shallow = false) => new Response(Uint8Array.from(Buffer.concat([
      ...(shallow ? [pkt(Buffer.from('shallow-info\n')), pkt(Buffer.from(`shallow ${commit}`)), Buffer.from('0001')] : []),
      pkt(Buffer.from('packfile\n')), pkt(Buffer.concat([Buffer.from([1]), data])), Buffer.from('0000'),
    ])), { headers: { 'content-type': 'application/x-git-upload-pack-result' } });
    const fetchFixture = (overLimit: boolean): typeof fetch => async (url, options) => {
      assert.equal(String(url), `${TERMINAL_GIT_URL}/git-upload-pack`);
      assert.equal(options?.redirect, 'error');
      const body = String(options?.body);
      if (body.includes('filter blob:none')) {
        assert(body.includes(`want ${commit}\n`));
        return response(pack([commit, root, leaderboard, submissions, nested]), true);
      }
      assert(body.includes(`want ${good}\n`) && body.includes(`want ${oversized}\n`));
      assert(!body.includes(excluded));
      if (overLimit) return new Response('', { headers: {
        'content-type': 'application/x-git-upload-pack-result', 'content-length': String(ARCHIVE_MAX_BYTES),
      } });
      return response(pack([good, oversized]));
    };
    const bare = join(dir, 'bare');
    const extracted = join(dir, 'extracted');
    mkdirSync(bare);
    const result = await readGitSubmissions(commit, bare, extracted, fetchFixture(false));
    assert.deepEqual(readdirSync(extracted), ['good.json']);
    assert.deepEqual([...result.files], [{ name: 'good.json', bytes: Buffer.from('{}') }]);
    assert.deepEqual(result.rejected, new Map([['archive_file_limit', 1], ['archive_not_regular', 1], ['archive_path', 1]]));

    const overLimit = join(dir, 'over-limit');
    mkdirSync(overLimit);
    await assert.rejects(readGitSubmissions(commit, overLimit, join(dir, 'unused'), fetchFixture(true)), { code: 'download_limit' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('T3 — exactly 20% malformed is tolerated; over 20% aborts', () => {
  const malformed = [{ name: 'broken.json', bytes: Buffer.from('{') }, file([])];
  const good = Array.from({ length: 4 }, (_, i) => file(submission(), `2026-01-0${i + 2}-synthetic.json`));
  for (const bad of malformed) {
    assert.equal(collect([...good, bad]).audit.skipped.get('malformed_json'), 1);
    assert.throws(() => collect([...good.slice(0, 3), bad]), { code: 'terminal_malformed_limit' });
  }
});

test('T4 — absent leaderboard means 4.0.0; unsupported explicit spelling is skipped', () => {
  const { leaderboard, ...legacy } = submission();
  assert.equal(collect([file(legacy)]).results[0]!.benchmark_version, '4.0.0');
  for (const value of ['4.1.0', '4-1', '4-1-0-0', null]) {
    assert.equal(collect([file({ ...legacy, leaderboard: value })]).audit.skipped.get('leaderboard_version'), 1);
  }
});

test('T5 — use actual file date prefix, not metadata', () => {
  assert.equal(collect([file()]).results[0]!.result_date, DAY);
  for (const name of ['no-date.json', '2025-02-29-impossible.json']) {
    assert.equal(collect([file(submission(), name)]).audit.skipped.get('result_date'), 1);
  }
});

test('T6 — metadata effort, even when source filter is null, is closed and not default', () => {
  assert.equal(collect([file()]).results[0]!.effort, 'none');
  for (const effort of ['default', MARKER, null]) {
    assert.equal(collect([file({ ...submission(), metadata: { reasoning_effort: effort } })]).audit.skipped.get('reasoning_effort'), 1);
  }
});

test('T7 — exact model resolution for all four identity classes, no loose matching', () => {
  for (const [upstream, canonical] of [
    ['alpha/one-1', 'alpha/one-1'], ['alpha/one-1-20250101', 'alpha/one-1'], ['beta/two-0', 'beta/two-1'],
    ['router/alpha/one-1', 'alpha/one-1'], ['alpha-lab/one-2', 'alpha/one-2'],
  ]) assert.equal(collect([file(withFilter({ model_name: upstream }))]).results[0]!.model, canonical);
  for (const value of [null, 'one-1', 'router/alpha/one-2', 'wrong-lab/one-2', 'Alpha/one-1']) {
    assert.equal(collect([file(withFilter({ model_name: value }))]).audit.skipped.get('unknown_model'), 1);
  }
});

test('T8 — unknown and unverified agents are skipped', () => {
  assert.equal(collect([file(withFilter({ agent: 'unknown' }))]).audit.skipped.get('unknown_harness'), 1);
  const input = registryInput();
  input.harnesses.find(row => row.id === 'h-one')!.verified_on = null;
  assert.equal(collectTerminalResults([file()], validateRegistry(input)).audit.skipped.get('unknown_harness'), 1);
});

test('T9 — invalid harness version is null', () => {
  assert.equal(collect([file()]).results[0]!.harness_version, '1.2.3');
  assert.equal(collect([file(withFilter({ agent_version: 'v1.2.3 release' }))]).results[0]!.harness_version, null);
});

test('T10 — consistency check rejects fractional units and out-of-range accuracy', () => {
  const row = collect([file()]).results[0]!;
  assert.equal(row.score, 66.67);
  assert.equal(row.ci95_half_width, 12.35);
  assert.equal(collect([file(withMetrics({ accuracy: 40.1, successes: 2, n_trials: 5, accuracy_ci95_half_width: 1.005 }))])
    .results[0]!.ci95_half_width, 1.01);
  assert.equal(collect([file(withMetrics({ accuracy: 40.101, successes: 2, n_trials: 5 }))]).audit.skipped.get('accuracy'), 1);
  for (const accuracy of [0.67, 101, -1, '66.67']) {
    assert.equal(collect([file(withMetrics({ accuracy }))]).audit.skipped.get('accuracy'), 1);
  }
});

test('T11 — number of trials must be a positive integer', () => {
  for (const n_trials of [0, undefined, 1.5, '3']) {
    assert.equal(collect([file(withMetrics({ n_trials }))]).audit.skipped.get('trials'), 1);
  }
});

test('T12 — display markers never enter the assembled snapshot', () => {
  const raw = submission();
  const poison = { ...raw, metadata: { ...raw.metadata, agent_display: MARKER, display_date: MARKER, model_display: MARKER },
    metrics: { ...raw.metrics, display_accuracy: MARKER, display_cost: MARKER }, display_extra: MARKER };
  const reg = registry();
  const snapshot = assembleSnapshot({ registry: reg, day: DAY, previous: prior(),
    revisions: { registry: COMMIT, 'models-dev': COMMIT, 'terminal-bench': COMMIT } },
  collectModelFacts(feed(), reg, prior()), collectTerminalResults([file(poison)], reg));
  assert.equal(snapshot.results.length, 1);
  assert.ok(!JSON.stringify(snapshot).includes(MARKER));
});

test('T13 — duplicate keeps later date, then later name, independent of order', () => {
  const raw = submission();
  const competitors = [
    file(withMetrics({ accuracy: 100, successes: 3 }), '2026-01-01-z.json'),
    file(raw, '2026-01-02-a.json'),
    file(withMetrics({ accuracy: 0, successes: 0 }), '2026-01-02-b.json'),
  ];
  for (const files of [competitors, [...competitors].reverse()]) {
    const imported = collect(files);
    assert.deepEqual(imported.results.map(({ score, result_date }) => ({ score, result_date })), [{ score: 0, result_date: DAY }]);
    assert.equal(imported.audit.skipped.get('duplicate_result'), 2);
  }
});

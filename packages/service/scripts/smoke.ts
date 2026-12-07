import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  BenchmarksOutput, EFFORTS, Health, LookupOutput, Registered, ReporterDeleted, ReporterView, ReviewsOutput,
  Snapshot, StatusOutput, SubmitOutput, TASK_TYPES, TokenRotated, VOCAB, VocabOutput, WINDOW_DAYS, WomError,
} from '@wom/contract';
import { renderLandingPage } from '@wom/contract';
import type { ReviewInput } from '@wom/contract';
import { CANNED_BENCHMARKS, CANNED_LOOKUP, CANNED_STATUS, FIXTURE_SNAPSHOT } from '@wom/contract/fixtures';
import { admin, listen, loadServiceConfig, openStore } from '../src/index.ts';
import type { Store } from '../src/index.ts';
import { PrefixLimit } from '../src/limits.ts';
import { CLOCK, DAY, error, note, redact, transcript, withService } from './smoke-http.ts';
import type { SmokeService } from './smoke-http.ts';

const summaryUrl = '/v1/reviews?model=alpha/one-1';
const privateUrl = '/v1/reviews?mine=true';
const reporterUrl = '/v1/reporters';
const me = `${reporterUrl}/me`;
const reviewUrl = '/v1/reviews';
const base = { model_id: 'alpha/one-1', harness_id: 'h-one', effort: 'high', task_type: 'fix_bug', task_size: 's' } as const;
const full: ReviewInput = {
  ...base, finished: 'full', checks: ['tests_run'], first_pass: true, review_rounds: 0,
  retries: 0, redone_by_other: false, merge_state: 'merged', failure_modes: [],
};
const none: ReviewInput = {
  ...base, finished: 'none', checks: [], first_pass: null, review_rounds: 0,
  retries: 1, redone_by_other: true, merge_state: 'rejected', failure_modes: ['incomplete'],
};
const infra: ReviewInput = {
  ...none, retries: 0, redone_by_other: false, merge_state: 'not_applicable', failure_modes: ['harness_failure'],
};
const cacheOff = { WOM_REVIEWS_CACHE_TTL_S: '0' };

function withStore<T>(path: string, run: (store: Store) => T): T {
  const store = openStore(path);
  try { return run(store); } finally { store.close(); }
}

function sql(path: string, query: string, ...args: string[]) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare(query).all(...args).map((row) => ({ ...row })); } finally { db.close(); }
}

function hash(text: string) { return createHash('sha256').update(text).digest('hex'); }

async function register(s: SmokeService, inviteCode?: string): Promise<Registered> {
  const res = await s.http('POST', reporterUrl, { data: inviteCode === undefined ? {} : { invite_code: inviteCode } });
  assert.equal(res.status, 201);
  assert.equal(res.headers['cache-control'], 'no-store');
  return Registered.parse(res.body);
}

async function view(s: SmokeService, token: string): Promise<ReporterView> {
  const res = await s.http('GET', me, { token });
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  return ReporterView.parse(res.body);
}

async function submit(s: SmokeService, token: string, data: ReviewInput, status = 201, key?: string): Promise<SubmitOutput> {
  const res = await s.http('POST', reviewUrl, { data, token, headers: key === undefined ? {} : { 'idempotency-key': key } });
  assert.equal(res.status, status);
  assert.equal(res.headers['cache-control'], 'no-store');
  return SubmitOutput.parse(res.body);
}

async function reviews(s: SmokeService, path = summaryUrl, token?: string): Promise<ReviewsOutput> {
  const res = await s.http('GET', path, { token });
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  return ReviewsOutput.parse(res.body);
}

function invite(db: string, group: string, uses = 1): string {
  return withStore(db, (store) => admin.createInvite(store, group, uses)).code;
}

async function teams(db: string, s: SmokeService) {
  const code = invite(db, 'ga', 2);
  const codes = ['gb', 'gc', 'gd', 'ge'].map((group) => invite(db, group));
  const [a1, a2] = await Promise.all([register(s, code), register(s, code)]);
  error(await s.http('POST', reporterUrl, { data: { invite_code: code } }), 403, 'invalid_invite');
  const b = await register(s, codes[0]!);
  const c = await register(s, codes[1]!);
  const d = await register(s, codes[2]!);
  const e = await register(s, codes[3]!);
  const n = await register(s);
  return { a1, a2, b, c, d, e, n, codes: [code, ...codes] };
}

async function launch(db: string): Promise<void> {
  await withService('E3', db, async (s) => {
    const health = await s.http('GET', '/healthz');
    assert.equal(health.status, 200);
    assert.deepEqual(Health.parse(health.body), { ok: true });
    const status = await s.http('GET', '/v1/status', { token: 'smoke-marker7' });
    assert.equal(status.status, 200);
    assert.equal(status.headers['cache-control'], 'no-store');
    assert.deepEqual(StatusOutput.parse(status.body), CANNED_STATUS);
    const snapshot = await s.http('GET', '/v1/snapshot');
    assert.equal(snapshot.status, 200);
    assert.deepEqual(Snapshot.parse(snapshot.body), FIXTURE_SNAPSHOT);
    assert.equal(snapshot.headers.etag, `"${hash(snapshot.text)}"`);
    assert.equal(snapshot.headers['cache-control'], 'public, max-age=3600');
    const vocab = await s.http('GET', '/v1/vocab');
    assert.equal(vocab.status, 200);
    assert.deepEqual(VocabOutput.parse(vocab.body), VOCAB);
    assert.equal(vocab.headers.etag, `"${hash(vocab.text)}"`);
    assert.equal(vocab.headers['cache-control'], 'public, max-age=3600');
    const lookup = await s.http('GET', '/v1/lookup?q=one-1');
    assert.equal(lookup.status, 200);
    assert.deepEqual(LookupOutput.parse(lookup.body), CANNED_LOOKUP);
    const benchmarks = await s.http('GET', '/v1/benchmarks?model=alpha/one-1');
    assert.equal(benchmarks.status, 200);
    assert.deepEqual(BenchmarksOutput.parse(benchmarks.body), CANNED_BENCHMARKS);
    const empty = await reviews(s);
    assert.deepEqual(empty.summary, {
      model: 'alpha/one-1', harness: null, effort: null, task_type: null, evidence: 'none', groups: '0',
      reviews: '0', own_reviews: null, stats: null,
    });
    assert.deepEqual(empty.breakdown, []);
    assert.deepEqual(sql(db, 'SELECT key, value FROM meta ORDER BY key'), [
      { key: 'last_utc_day', value: DAY },
      { key: 'schema_version', value: '1' },
      { key: 'visibility_epoch', value: '0' },
    ]);
    assert.deepEqual(sql(db, 'PRAGMA journal_mode'), [{ journal_mode: 'wal' }]);
    note('E3', 'listening first; SQLite WAL schema 1, fixture, vocab ETags and empty launch verified');
  });
}

async function identity(db: string): Promise<void> {
  await withService('E4', db, async (s) => {
    const { a1, a2, b, c, d, e, n, codes } = await teams(db, s);
    const roster = withStore(db, (store) => admin.listReporters(store));
    assert.equal(roster.length, 7);
    assert.equal(roster.find((row) => row.reporter_id === a1.reporter_id)?.group, 'ga');
    assert.equal(roster.find((row) => row.reporter_id === a2.reporter_id)?.group, 'ga');
    assert.equal(roster.find((row) => row.reporter_id === n.reporter_id)?.group, null);
    assert.ok(withStore(db, (store) => admin.listInvites(store)).every((row) => row.uses_left === 0));
    for (const reporter of [a1, a2, b, c, d, e, n]) {
      assert.deepEqual(await view(s, reporter.token), {
        contract: 1, reporter_id: reporter.reporter_id, identity: reporter === n ? 'anonymous' : 'invite',
        stratum: reporter === n ? 'anonymous' : 'trusted', reviews: 0, created_on: DAY,
      });
    }
    const response = await s.http('POST', `${me}/token`, { token: a1.token, data: {} });
    assert.equal(response.status, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    const rotated = TokenRotated.parse(response.body);
    assert.equal(rotated.reporter_id, a1.reporter_id);
    assert.notEqual(rotated.token, a1.token);
    error(await s.http('GET', me, { token: a1.token }), 401, 'invalid_token');
    assert.equal((await view(s, rotated.token)).reporter_id, a1.reporter_id);
    assert.deepEqual(sql(db, 'SELECT token_hash FROM reporters WHERE id = ?', a1.reporter_id), [{ token_hash: hash(rotated.token) }]);
    const onDisk = sql(db, 'SELECT code_hash FROM invites ORDER BY code_hash').map((row) => row.code_hash);
    assert.deepEqual(onDisk, codes.map(hash).sort());
    note('E4', 'seven registrations, atomic invite exhaustion, identity, rotation and token/code hashes verified');
  });
}

async function registrationModes(db: string): Promise<void> {
  const code = invite(db, 'ga', 2);
  await withService('E4', db, async (s) => {
    const statusWire = await s.http('GET', '/v1/status');
    assert.equal(statusWire.status, 200);
    const status = StatusOutput.parse(statusWire.body);
    assert.equal(status.registration, 'closed');
    assert.deepEqual(status.identity_modes, []);
    error(await s.http('POST', reporterUrl, { data: {} }), 403, 'registration_closed');
    error(await s.http('POST', reporterUrl, { data: { invite_code: code } }), 403, 'registration_closed');
    assert.equal(withStore(db, (store) => admin.listInvites(store))[0]?.uses_left, 2);
  }, { env: { WOM_REGISTRATION: 'closed' } });
  await withService('E4', db, async (s) => {
    const statusWire = await s.http('GET', '/v1/status');
    assert.equal(statusWire.status, 200);
    const status = StatusOutput.parse(statusWire.body);
    assert.equal(status.registration, 'invite');
    assert.deepEqual(status.identity_modes, ['invite']);
    error(await s.http('POST', reporterUrl, { data: {} }), 403, 'invite_required');
    assert.equal((await register(s, code)).stratum, 'trusted');
  }, { env: { WOM_REGISTRATION: 'invite' } });
  await withService('E4', db, async (s) => {
    const n = await register(s);
    const n2 = await register(s);
    const trusted = await register(s, code);
    await submit(s, n.token, full);
    error(await s.http('POST', reviewUrl, { token: n2.token, data: full }), 429, 'rate_limited');
    assert.equal((await view(s, n2.token)).reviews, 0);
    await submit(s, trusted.token, full);
    note('E4', 'closed and invite registration modes and global anonymous review cap verified');
  }, { env: { WOM_ANON_DAILY_REVIEW_CAP: '1' } });
}

async function replacement(db: string): Promise<void> {
  let durable: { a: Registered; target: string } | undefined;
  await withService('E5', db, async (s) => {
    const a = await register(s, invite(db, 'ga'));
    const b = await register(s, invite(db, 'gb'));
    const added = await submit(s, a.token, full);
    assert.equal(added.revision, 1);
    assert.equal(added.stratum, 'trusted');
    assert.equal(added.updatable_until, '2026-03-02');
    const replace = { ...full, review_id: added.review_id, model_id: 'alpha/one-1-20250101', harness_id: 'hone' };
    const second = await submit(s, a.token, replace, 200);
    assert.equal(second.revision, 2);
    assert.equal((await view(s, a.token)).reviews, 1);
    error(await s.http('POST', reviewUrl, { token: b.token, data: replace }), 404, 'unknown_review');
    for (let revision = 3; revision <= 5; revision++) assert.equal((await submit(s, a.token, replace, 200)).revision, revision);
    error(await s.http('POST', reviewUrl, { token: a.token, data: replace }), 409, 'not_updatable');
    error(await s.http('POST', reviewUrl, { token: a.token, data: { ...full, model_id: 'beta/missing' } }), 404, 'unknown_model');
    error(await s.http('POST', reviewUrl, { token: a.token, data: { ...full, harness_id: 'missing-h' } }), 404, 'unknown_harness');
    assert.deepEqual(error(await s.http('POST', reviewUrl, { token: a.token, data: { ...full, checks: [] } }), 400, 'invalid_request').fields,
      ['checks', 'first_pass']);

    const k1 = 'smoke-marker7_idem_first_write';
    const k2 = 'smoke-marker7_idem_replacement';
    const original = await submit(s, a.token, full, 201, k1);
    const reordered = Object.fromEntries(Object.entries(full).reverse()) as ReviewInput;
    assert.deepEqual(await submit(s, a.token, reordered, 200, k1), original);
    assert.equal((await view(s, a.token)).reviews, 2);
    error(await s.http('POST', reviewUrl, { token: a.token, data: none, headers: { 'idempotency-key': k1 } }), 409, 'idempotency_conflict');
    const amended = { ...none, review_id: original.review_id, model_id: 'beta/two-0', harness_id: 'hone' };
    const update = await submit(s, a.token, amended, 200, k2);
    assert.equal(update.revision, 2);
    assert.deepEqual(await submit(s, a.token, amended, 200, k2), update);
    const row = sql(db, 'SELECT idem_hash, model_id, harness_id, first_pass, retries, revision, created_on FROM reviews WHERE id = ?', original.review_id);
    assert.deepEqual(row, [{ idem_hash: hash(`${a.reporter_id}:${k2}`), model_id: 'beta/two-1', harness_id: 'h-one',
      first_pass: null, retries: 1, revision: 2, created_on: DAY }]);
    assert.notEqual((await submit(s, a.token, full, 201, k1)).review_id, original.review_id);
    assert.notEqual((await submit(s, b.token, full, 201, k1)).review_id, original.review_id);
    const toDelete = await s.http('DELETE', me, { token: b.token });
    assert.equal(toDelete.status, 200);
    assert.deepEqual(ReporterDeleted.parse(toDelete.body), { contract: 1, deleted_reviews: 1 });
    error(await s.http('GET', me, { token: b.token }), 401, 'invalid_token');
    assert.deepEqual(sql(db, 'SELECT id FROM reviews WHERE reporter_id = ?', b.reporter_id), []);
    const seam = await submit(s, a.token, { ...full, model_id: 'alpha/one-2' });
    durable = { a, target: seam.review_id };
    const onDisk = Buffer.concat([await readFile(db), await readFile(`${db}-wal`)]);
    assert.equal(onDisk.includes(k1), false);
    assert.equal(onDisk.includes(k2), false);
    assert.equal(onDisk.includes(a.token), false);
    assert.equal(onDisk.includes(b.token), false);
    note('E5', '201/200 idempotency, last-write replacement, revision cap, ownership, strict input and delete cascade verified');
  });

  assert.ok(durable);
  const { a, target } = durable;
  await withService('E5', db, async (s) => {
    assert.equal((await reviews(s, `${summaryUrl}&window_days=30`)).summary.reviews, '1_9');
    await s.clock(Date.parse('2026-03-02T12:00:00.000Z'));
    assert.equal((await reviews(s, `${summaryUrl}&window_days=30`)).summary.reviews, '0');
    assert.deepEqual(sql(db, 'SELECT model_id, revision FROM reviews WHERE id = ?', target), [{ model_id: 'alpha/one-1', revision: 1 }]);
    assert.equal((await submit(s, a.token, { ...full, review_id: target }, 200)).revision, 2);
    await s.clock(Date.parse('2026-03-03T12:00:00.000Z'));
    error(await s.http('POST', reviewUrl, { token: a.token, data: { ...full, review_id: target } }), 409, 'not_updatable');
    note('E5', 'restart reconciliation, 30-day read window and day-30 acceptance / day-31 rejection verified');
  }, { now: '2026-03-01T12:00:00.000Z', snapshot: 'redirect' });
}

async function weighting(db: string, cacheDb: string): Promise<void> {
  await withService('E6', db, async (s) => {
    const { a1, a2, b, c, d, e, n } = await teams(db, s);
    for (let i = 0; i < 50; i++) await submit(s, a1.token, none);
    for (const actor of [a2, b, c, d]) await submit(s, actor.token, full);
    const thin = await reviews(s);
    assert.equal(thin.summary.evidence, 'insufficient');
    assert.equal(thin.summary.groups, '1_4');
    assert.equal(thin.summary.reviews, '10_99');
    assert.equal(thin.summary.stats, null);
    assert.equal(thin.breakdown[0]?.stats, null);
    await submit(s, e.token, full);
    const weighted = await reviews(s);
    const expected = {
      finished_full_rate: 0.9, finished_none_rate: 0.1, checked_rate: 0.9, first_pass_rate: 1,
      merged_rate: 0.9, redone_rate: 0.1, mean_review_rounds: 0, mean_retries: 0.1,
      check_rates: { tests_run: 0.9 }, failure_mode_rates: {}, harness_failure_rate: 0, newest_review_month: '2026-01',
    };
    assert.deepEqual(weighted.summary, { ...thin.summary, evidence: 'low', groups: '5_9', stats: expected });
    assert.deepEqual(weighted.breakdown, [{ ...weighted.summary, harness: 'h-one', effort: 'high' }]);
    assert.deepEqual((await reviews(s, `${summaryUrl}&harness=hone&effort=high`)).breakdown, []);
    note('E6', 'five groups produce exact trusted outcome rates', weighted.summary.stats);
    for (let i = 0; i < 5; i++) await submit(s, n.token, none);
    assert.deepEqual(await reviews(s), weighted);
    await submit(s, b.token, infra);
    const withInfra = await reviews(s);
    assert.deepEqual(withInfra, {
      ...weighted, summary: { ...weighted.summary, stats: { ...expected, harness_failure_rate: 0.1 } },
      breakdown: weighted.breakdown.map((cell) => ({ ...cell, stats: { ...expected, harness_failure_rate: 0.1 } })),
    });
    const own = await reviews(s, privateUrl, n.token);
    assert.equal(own.summary.evidence, 'own');
    assert.equal(own.scope, 'mine');
    assert.equal(own.summary.own_reviews, 5);
    assert.equal(own.summary.groups, '0');
    assert.deepEqual(own.summary.stats, {
      finished_full_rate: 0, finished_none_rate: 1, checked_rate: 0, first_pass_rate: null, merged_rate: 0,
      redone_rate: 1, mean_review_rounds: 0, mean_retries: 1, check_rates: {}, failure_mode_rates: { incomplete: 1 },
      harness_failure_rate: 0, newest_review_month: '2026-01',
    });
    await submit(s, n.token, { ...full, harness_id: 'h-two', effort: 'low' });
    await submit(s, b.token, { ...infra, effort: 'medium' });
    const infraOnly = (await reviews(s, `${privateUrl}&effort=medium`, b.token)).summary;
    assert.equal(infraOnly.own_reviews, 1);
    assert.equal(infraOnly.evidence, 'none');
    assert.equal(infraOnly.stats, null);
    assert.deepEqual((await reviews(s)).breakdown, withInfra.breakdown);
    assert.equal((await reviews(s, `${summaryUrl}&harness=h-two`)).summary.reviews, '0');
    // Five outcome groups but only four groups define first pass and decided merge.
    for (const actor of [a1, b, c, d, e]) {
      const payload = actor === e ? { ...full, checks: [], first_pass: null, merge_state: 'pending' as const } : full;
      await submit(s, actor.token, { ...payload, model_id: 'alpha/one-2' });
    }
    const nullable = (await reviews(s, '/v1/reviews?model=alpha/one-2')).summary;
    assert.equal(nullable.evidence, 'low');
    assert.equal(nullable.stats?.first_pass_rate, null);
    assert.equal(nullable.stats?.merged_rate, null);
    await s.clock(Date.parse(CLOCK) + 60_000);
    withStore(db, (store) => admin.setGroup(store, e.reporter_id, 'ga'));
    assert.equal((await reviews(s)).summary.evidence, 'insufficient');
    withStore(db, (store) => admin.setGroup(store, e.reporter_id, null));
    assert.equal((await reviews(s)).summary.evidence, 'low');
    withStore(db, (store) => admin.revokeReporter(store, e.reporter_id));
    assert.equal((await reviews(s)).summary.evidence, 'insufficient');
    error(await s.http('GET', privateUrl, { token: e.token }), 403, 'reporter_revoked');
    note('E6', 'exact rates; private, infra-only, nullable thresholds and revocation verified', withInfra.summary.stats);
  }, { env: cacheOff });

  await withService('E6', cacheDb, async (s) => {
    const before = await reviews(s);
    const a = await register(s, invite(cacheDb, 'ga'));
    await submit(s, a.token, full);
    assert.equal((await reviews(s, privateUrl, a.token)).summary.own_reviews, 1);
    assert.equal((await reviews(s, `${summaryUrl}&task_type=fix_bug`)).summary.evidence, 'insufficient');
    await s.clock(Date.parse(CLOCK) + 59_000);
    assert.deepEqual(await reviews(s, '/v1/reviews?window_days=180&model=alpha/one-1-20250101&mine=false'), before);
    await s.clock(Date.parse(CLOCK) + 60_000);
    const warmed = await reviews(s);
    assert.equal(warmed.summary.evidence, 'insufficient');
    const closed = await reviews(s, `${summaryUrl}&harness=h-one&effort=high&task_type=fix_bug`);
    assert.equal(closed.summary.evidence, 'insufficient');
    assert.deepEqual(closed.breakdown, []);
    assert.equal(closed.truncated, false);
    withStore(cacheDb, store => admin.revokeReporter(store, a.reporter_id));
    assert.equal((await reviews(s)).summary.evidence, 'none');
    assert.equal((await reviews(s, `${summaryUrl}&window_days=30`)).summary.evidence, 'none');
    await s.clock(Date.parse(CLOCK) + 120_000);
    assert.equal((await reviews(s)).summary.evidence, 'none');
    note('E6', 'default cache expired at +60s; public revocation invalidated the epoch immediately and a fully specified filter had no breakdown');
  });
}

async function exactHalf(db: string): Promise<void> {
  await withService('E6', db, async s => {
    const people = [];
    for (const group of ['ga', 'gb', 'gc', 'gd', 'ge']) people.push(await register(s, invite(db, group)));
    people.sort((a, b) => a.reporter_id < b.reporter_id ? -1 : 1);
    const counts = [[16, 16, 17], [16, 16, 17], [16, 16, 16, 17], [19], [16, 16, 16, 16, 17, 17]];
    for (const task_type of ['fix_bug', 'refactor'] as const) {
      for (const [i, reporter] of people.entries()) {
        const index = task_type === 'fix_bug' || i < 3 ? i : 7 - i;
        for (const n of counts[index]!) {
          await submit(s, reporter.token, { ...full, task_type, first_pass: false, review_rounds: n, retries: n });
        }
      }
      const output = await reviews(s, `${summaryUrl}&task_type=${task_type}&harness=h-one&effort=high`);
      assert.deepEqual([output.summary.stats?.mean_review_rounds, output.summary.stats?.mean_retries], [16.9, 16.9]);
    }
    note('E6', 'Exact 16.85 rounds to 16.9 under both reporter permutations');
  }, { env: cacheOff });
}

async function retentionAndClocks(path: string, backup: string): Promise<void> {
  let anonymous: Registered | undefined;
  let trusted: Registered | undefined;
  const marker = '192.0.2.0/24';
  const day = Date.parse(CLOCK);
  const tomorrow = day + 86_400_000;
  const pending = await withService('retention', path, async s => {
    anonymous = Registered.parse((await s.http('POST', reporterUrl, { data: {}, headers: { 'x-forwarded-for': '192.0.2.1' } })).body);
    trusted = await register(s, invite(path, 'ga'));
    await submit(s, anonymous.token, full);
    await s.clock(tomorrow);
    await submit(s, anonymous.token, full);
    const newer = await submit(s, trusted.token, full);
    await s.clock(day);
    error(await s.http('POST', reviewUrl, { data: full, token: anonymous.token }), 429, 'rate_limited');
    await submit(s, trusted.token, { ...full, review_id: newer.review_id }, 200);
    assert.deepEqual(sql(path, 'SELECT created_on, updated_on FROM reviews WHERE id = ?', newer.review_id),
      [{ created_on: '2026-02-01', updated_on: '2026-02-01' }]);
    return newer.review_id;
  }, { env: { WOM_ANON_DAILY_REVIEW_CAP: '1', WOM_TRUSTED_PROXY_HOPS: '1' } });
  const reserved = new DatabaseSync(path);
  try {
    const insert = reserved.prepare(`INSERT INTO reporters (id, token_hash, identity, created_on)
      VALUES (?, ?, 'github', '2025-01-01')`);
    insert.run('rep_' + 'a'.repeat(32), 'a'.repeat(64));
    insert.run('rep_' + 'b'.repeat(32), 'b'.repeat(64));
    reserved.prepare(`INSERT INTO reviews (id, reporter_id, body_hash, model_id, harness_id, effort,
      task_type, task_size, finished, checks, review_rounds, retries, redone_by_other, merge_state,
      failure_modes, infra_only, created_on, updated_on)
      VALUES (?, ?, ?, 'alpha/one-1', 'h-one', 'high', 'fix_bug', 's', 'full', 0, 0, 0, 0, 'merged',
      0, 0, '2025-01-01', '2025-01-01')`).run('rev_' + 'a'.repeat(32), 'rep_' + 'a'.repeat(32), 'a'.repeat(64));
  } finally { reserved.close(); }
  assert((await readFile(path)).includes(marker));
  await withService('retention', path, async s => {
    assert(anonymous && trusted);
    error(await s.http('GET', me, { token: anonymous.token }), 401, 'invalid_token');
    assert.equal((await view(s, trusted.token)).reviews, 1);
    assert.deepEqual(sql(path, 'SELECT id FROM reviews ORDER BY id').map(row => row.id).sort(),
      [pending, 'rev_' + 'a'.repeat(32)].sort());
    assert.deepEqual(sql(path, "SELECT COUNT(*) AS n FROM reporters WHERE identity = 'github'"), [{ n: 2 }]);
    const store = openStore(path);
    try { await admin.backup(store, backup); } finally { store.close(); }
    for (const file of [path, path + '-wal', backup]) {
      assert(!(await readFile(file)).includes(marker), 'Expired prefix remains in SQLite bytes');
    }
  }, { now: new Date(tomorrow + 181 * 86_400_000).toISOString() });
  note('retention', 'UTC rollback preserved spend and update dates; expired anonymous rows and prefix bytes were pruned before backup');
}

async function cheapAggregations(path: string): Promise<void> {
  await withService('budget-cheap', path, async s => {
    await s.aggregationCost(1);
    const queries = ['h-one', 'h-two'].flatMap(harness => EFFORTS.flatMap(effort =>
      TASK_TYPES.flatMap(type => WINDOW_DAYS.map(days =>
        `${summaryUrl}&harness=${harness}&effort=${effort}&task_type=${type}&window_days=${days}`))));
    const from = (prefix: number) => ({ headers: { 'x-forwarded-for': `2001:db8:0:${prefix}::1` } });
    const cheapRead = async (index: number, prefix: number) => {
      const response = await s.http('GET', queries[index]!, from(prefix));
      assert.equal(response.status, 200, 'A cheap, distinct filter should fit the global time budget');
      assert.equal(ReviewsOutput.parse(response.body).summary.evidence, 'none');
    };

    for (let i = 0; i < 360; i++) await cheapRead(i, i % 4 + 1);
    for (let i = 360; i < 390; i++) await cheapRead(i, 1);
    assert.equal(error(await s.http('GET', queries[390]!, from(1)), 429, 'rate_limited').retry_after_s, 60);
    await cheapRead(390, 2);
    note('budget-cheap', '391 distinct cache misses passed in one minute from four prefixes; only the 121st read from one prefix got 429');
  }, { env: { WOM_TRUSTED_PROXY_HOPS: '1' } });
}

async function aggregationBudget(path: string): Promise<void> {
  await withService('budget-time', path, async s => {
    const start = Date.parse(CLOCK);
    const reporter = await register(s);
    const cached = await reviews(s);
    assert.equal(cached.summary.evidence, 'none');
    await s.aggregationCost(10_500);
    await reviews(s, summaryUrl + '&window_days=30');
    assert.equal((await reviews(s, privateUrl, reporter.token)).summary.own_reviews, 0);

    const uncached = summaryUrl + '&window_days=90';
    const headers = { 'x-forwarded-for': '2001:db8::2' };
    const expectLimit = async (retry: number) => {
      const response = await s.http('GET', uncached, { headers });
      assert.equal(error(response, 429, 'rate_limited').retry_after_s, retry);
    };
    await expectLimit(39);
    assert.equal(error(await s.http('GET', privateUrl, { token: reporter.token }), 429, 'rate_limited').retry_after_s, 39);
    assert.deepEqual(await reviews(s), cached);
    await s.clock(start - 1000);
    await expectLimit(39);
    await s.clock(start + 59_001);
    await expectLimit(1);
    await s.clock(start + 60_000);
    await reviews(s, uncached);
    note('budget-time', '21,000 ms of public and mine aggregation exhausted the budget; Retry-After was 39 s and then 1 s, cache hit passed, and the next minute reopened');

    await s.clock(start + 119_000);
    await s.aggregationCost(20_005);
    await reviews(s, summaryUrl + '&effort=high');
    // 19,005 ms were spent in the new minute. This read takes it to exactly 20,000.
    await s.aggregationCost(995);
    await reviews(s, summaryUrl + '&effort=low');
    const limited = await s.http('GET', summaryUrl + '&effort=max');
    assert.equal(error(limited, 429, 'rate_limited').retry_after_s, 40);
    note('budget-time', 'A query crossing the minute boundary charged 19,005 ms to the new minute; 995 ms more exhausted it');
  }, { env: { WOM_TRUSTED_PROXY_HOPS: '1' } });
}

async function breakdownOrdering(db: string): Promise<void> {
  await withService('E6', db, async (s) => {
    const a = await register(s, invite(db, 'ga'));
    const harnesses = ['direct-api', 'h-one', 'h-two', 'other'];
    const efforts = ['high', 'low', 'medium'] as const;
    const order = harnesses.flatMap((harness) => efforts.map((effort) => ({ harness, effort })));
    for (const { harness, effort } of [...order].reverse()) {
      await submit(s, a.token, { ...full, harness_id: harness, effort });
    }
    const output = await reviews(s);
    assert.equal(output.min_groups, 1);
    assert.equal(output.truncated, true);
    assert.equal(output.summary.evidence, 'low');
    assert.deepEqual(output.breakdown.map(({ harness, effort }) => ({ harness, effort })), order.slice(0, 10));
    note('E6', '12 evidence cells sorted independently of write order and cut to ten');
  }, { env: { ...cacheOff, WOM_MIN_GROUPS: '1' } });
}

async function breakdownCutoff(path: string): Promise<void> {
  openStore(path).close();
  const seed = new DatabaseSync(path);
  try {
    seed.prepare(`WITH RECURSIVE rows(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM rows WHERE i < 5561)
      INSERT INTO reporters (id, token_hash, identity, group_slug, created_on)
      SELECT printf('rep_%032x', i), printf('%064x', i), 'invite',
        CASE WHEN i <= 5555 OR i = 5561 THEN 'same-team' ELSE 'fixture-' || i END, ? FROM rows`).run(DAY);
    const seedReviews = (selection: string) => seed.exec(`
      INSERT INTO reviews (id, reporter_id, body_hash, model_id, harness_id, effort, task_type, task_size,
        finished, checks, first_pass, review_rounds, retries, redone_by_other, merge_state, failure_modes,
        infra_only, created_on, updated_on)
      SELECT printf('rev_%032x', rowid * 10 + e), id, token_hash, 'alpha/one-1', harness, effort, 'fix_bug', 's',
        'full', 1, 1, 0, 0, 0, 'merged', 0, 0, created_on, created_on
      FROM (${selection})`);
    seedReviews(`SELECT p.rowid, p.*, 'direct-api' AS harness, v.e, v.effort
      FROM reporters p CROSS JOIN (
        SELECT 0 AS e, 'default' AS effort UNION ALL SELECT 1, 'none' UNION ALL SELECT 2, 'minimal'
        UNION ALL SELECT 3, 'low' UNION ALL SELECT 4, 'medium' UNION ALL SELECT 5, 'high'
        UNION ALL SELECT 6, 'xhigh' UNION ALL SELECT 7, 'max' UNION ALL SELECT 8, 'ultra'
      ) AS v WHERE p.rowid <= 5555
      UNION ALL SELECT p.rowid, p.*, 'h-one', 0, 'high' FROM reporters p WHERE p.rowid BETWEEN 5556 AND 5560`);
    await withService('E6', path, async (s) => {
      const before = await reviews(s);
      assert.equal(before.truncated, false);
      assert.equal(before.breakdown[0]?.harness, 'h-one');
      assert.equal(before.breakdown[0]?.stats?.finished_full_rate, 1);
      seedReviews(`SELECT p.rowid, p.*, 'direct-api' AS harness, 0 AS e, 'default' AS effort
        FROM reporters p WHERE p.rowid = 5561`);
      const after = await reviews(s);
      assert.equal(after.truncated, false);
      assert.deepEqual(after.breakdown[0], before.breakdown[0]);
      assert.deepEqual(after.summary, before.summary);
    }, { env: cacheOff });
  } finally {
    seed.close();
  }
  note('E6', 'A qualifying cell survived 50,001 reporter rows and 9 cells from one group');
}

async function httpEdges(db: string, proxyDb: string): Promise<void> {
  await withService('E9', db, async (s) => {
    const origin = { origin: 'https://evil.example' };
    error(await s.http('POST', '/mcp', { headers: origin, data: {} }), 403, 'origin_not_allowed');
    error(await s.http('GET', '/v1/lookup?q=one-1', { headers: origin }), 403, 'origin_not_allowed');
    error(await s.http('GET', '/healthz', { headers: origin }), 403, 'origin_not_allowed');
    for (const host of ['outside.example', 'smoke-marker7 invalid host']) {
      error(await s.http('GET', '/v1/status', { headers: { host } }), 403, 'host_not_allowed');
      assert.equal((await s.http('GET', '/healthz', { headers: { host } })).status, 200);
    }
    assert.equal((await s.http('GET', '/v1/status', { headers: { host: 'service.example:444', origin: 'https://trusted.example' } })).status, 200);
    for (const path of ['/', '/?smoke-marker7=smoke-marker7']) {
      const page = await s.http('GET', path, { html: true });
      assert.equal(page.status, 200);
      assert.equal(page.text, renderLandingPage('https://service.example'));
      assert.ok(page.text.includes('<code>https://service.example/mcp</code>'));
      assert.equal(page.headers['cache-control'], 'public, max-age=60');
      assert.equal(page.headers['referrer-policy'], 'no-referrer');
    }
    error(await s.http('POST', '/', { data: {} }), 405, 'method_not_allowed');
    error(await s.http('GET', '/', { headers: { host: 'outside.example' } }), 403, 'host_not_allowed');
    error(await s.http('GET', '/mcp'), 405, 'method_not_allowed');
    error(await s.http('DELETE', '/mcp'), 405, 'method_not_allowed');
    assert.equal((await s.http('HEAD', '/v1/status')).status, 405);
    error(await s.http('GET', '/smoke-marker7'), 404, 'not_found');
    error(await s.http('GET', '/v1/lookup?q=fixture-error'), 500, 'internal');
    error(await s.http('GET', '/v1/lookup?q=fixture-extra'), 500, 'internal');
    error(await s.http('GET', '/v1/lookup?q=one-1&smoke-marker7=1'), 400, 'invalid_request');
    error(await s.http('GET', '/v1/lookup?q=one-1&%71=one-2'), 400, 'invalid_request');
    error(await s.http('GET', '/v1/lookup?q=one-1&limit=1e0'), 400, 'invalid_request');
    error(await s.http('GET', '/v1/status', { headers: { 'wom-contract': '2' } }), 400, 'unsupported_contract');
    error(await s.http('POST', reviewUrl, { raw: 'x'.repeat(17 * 1024), chunked: true }), 413, 'too_large');
    error(await s.http('POST', reviewUrl, { raw: 'x'.repeat(17 * 1024), headers: { 'content-type': 'text/plain', 'wom-contract': '2' } }), 413, 'too_large');
    error(await s.http('POST', '/mcp', { raw: 'x'.repeat(65_537) }), 413, 'too_large');
    error(await s.http('POST', reviewUrl, { raw: 'smoke-marker7', headers: { 'content-type': 'text/plain' } }), 415, 'unsupported_media_type');
    error(await s.http('POST', reviewUrl, { raw: 'smoke-marker7' }), 401, 'auth_required');
    const n = await register(s);
    error(await s.http('POST', reviewUrl, { raw: 'smoke-marker7', token: n.token }), 400, 'invalid_request');
    assert.deepEqual(error(await s.http('POST', reviewUrl, { data: { ...full, 'smoke-marker7': false }, token: n.token }), 400,
      'invalid_request').fields, ['unknown_field']);
    const capKey = 'smoke-marker7_daily_cap_retry';
    const first = await submit(s, n.token, full, 201, capKey);
    for (let i = 1; i < 30; i++) await submit(s, n.token, full);
    assert.deepEqual(await submit(s, n.token, full, 200, capKey), first);
    assert.deepEqual(error(await s.http('POST', reviewUrl, { token: n.token, data: full }), 429, 'rate_limited'),
      { error: 'rate_limited', retry_after_s: 43_200 });
    for (let i = 1; i < 5; i++) {
      const res = await s.http('POST', reporterUrl, { data: {}, headers: { 'x-forwarded-for': `192.0.${i}.1` } });
      assert.equal(res.status, 201);
    }
    error(await s.http('POST', reporterUrl, { data: {}, headers: { 'x-forwarded-for': '192.0.10.1' } }), 429, 'rate_limited');
    error(await s.http('POST', reporterUrl, { data: { invite_code: `inv_${'A'.repeat(22)}` } }), 403, 'invalid_invite');
    error(await s.http('POST', reporterUrl, { data: { invite_code: 'smoke-marker7' } }), 400, 'invalid_request');
    assert.equal((await s.http('GET', '/v1/status', { token: 'smoke-marker7' })).status, 200);
    for (let i = 0; i < 20; i++) error(await s.http('GET', me, { token: 'smoke-marker7' }), 401, 'invalid_token');
    assert.deepEqual(error(await s.http('GET', me, { token: 'smoke-marker7' }), 429, 'rate_limited'),
      { error: 'rate_limited', retry_after_s: 3600 });
    error(await s.http('GET', '/v1/status', { token: n.token }), 429, 'rate_limited');
    error(await s.http('POST', '/mcp', { token: n.token, data: {} }), 429, 'rate_limited');
    assert.equal((await s.http('GET', '/v1/status')).status, 200);
    error(await s.http('POST', '/mcp', { data: {} }), 404, 'not_found');
    await s.clock(Date.parse(CLOCK) + 3_600_000);
    assert.equal((await view(s, n.token)).reporter_id, n.reporter_id);
    note('E9', 'Host/Origin, methods, strict requests and egress, body caps, daily limits and auth limit verified');
  }, { env: { WOM_PUBLIC_ORIGIN: 'https://service.example', WOM_ALLOWED_ORIGINS: 'https://trusted.example' } });

  await withService('E9', db, async (s) => {
    error(await s.http('POST', reporterUrl, { data: {} }), 429, 'rate_limited');
    await s.clock(Date.parse(CLOCK) + 86_400_000);
    await register(s);
    note('E9', 'registration counter survived a process restart and reset on the next UTC day');
  });

  await withService('E9', proxyDb, async (s) => {
    const read = (path: string, addresses: string) => s.http('GET', path, { headers: { 'x-forwarded-for': addresses } });
    for (let i = 0; i < 117; i++) {
      assert.equal((await read(summaryUrl, `203.0.113.5, 192.0.2.${i}, 198.51.100.7`)).status, 200);
    }
    assert.equal((await read('/v1/benchmarks?model=alpha/one-1', '::ffff:c000:02ff, 198.51.100.7')).status, 200);
    const proxy = { 'x-forwarded-for': '192.0.2.9, 198.51.100.7' };
    error(await s.http('POST', '/mcp', { raw: 'x'.repeat(65_537), headers: { ...proxy, 'content-type': 'text/plain' } }),
      415, 'unsupported_media_type');
    error(await s.http('GET', '/v1/lookup?q=one-1', { headers: { ...proxy, 'wom-contract': '2' } }), 400, 'unsupported_contract');
    error(await s.http('POST', '/mcp', { raw: 'x'.repeat(65_537), headers: { ...proxy, 'content-type': 'text/plain' } }),
      429, 'rate_limited');
    assert.deepEqual(error(await read('/v1/lookup?q=one-1', '::ffff:192.0.2.9, 198.51.100.7'), 429, 'rate_limited'),
      { error: 'rate_limited', retry_after_s: 60 });
    assert.equal((await read(summaryUrl, '192.0.3.1, 198.51.100.7')).status, 200);
    assert.equal((await read(summaryUrl, 'smoke-marker7, 198.51.100.7')).status, 200);
    for (const ip of ['2001:db8:1:2::1', '2001:0db8:0001:0002::a', '2001:db8:1:2::5', '2001:db8:1:2::6', '2001:db8:1:2::7']) {
      assert.equal((await s.http('POST', reporterUrl, { data: {}, headers: { 'x-forwarded-for': `${ip}, 198.51.100.7` } })).status, 201);
    }
    error(await s.http('POST', reporterUrl, { data: {}, headers: { 'x-forwarded-for': '2001:db8:1:2::8, 198.51.100.7' } }), 429, 'rate_limited');
    assert.equal((await s.http('POST', reporterUrl, { data: {}, headers: { 'x-forwarded-for': '2001:db8:1:3::8, 198.51.100.7' } })).status, 201);
    assert.deepEqual(sql(proxyDb, "SELECT subject FROM daily_counters WHERE scope = 'registrations_prefix' ORDER BY subject"),
      [{ subject: '2001:db8:1:2::/64' }, { subject: '2001:db8:1:3::/64' }]);
    await s.clock(Date.parse(CLOCK) + 60_000);
    assert.equal((await read(summaryUrl, '192.0.2.1, 198.51.100.7')).status, 200);
    note('E9', 'shared 120-request read window, proxy hop, IPv4-mapped IPv6 and IPv6 /64 buckets verified');
  }, { env: { WOM_TRUSTED_PROXY_HOPS: '2' } });
}

async function responseWriteFailure(db: string): Promise<void> {
  const listener = await listen({
    config: loadServiceConfig({}, { host: '127.0.0.1', port: 0, db }),
    app: { fetch: () => new Response(new ReadableStream({
      start(controller) { controller.error(new Error('synthetic-dependency-diagnostic')); },
    })) },
  });
  try {
    const response = await fetch(`http://127.0.0.1:${listener.port}/healthz`);
    assert.equal(response.status, 500);
    assert.equal(response.headers.get('wom-contract'), '1');
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(await response.text(), '{"error":"internal"}');
    note('E9', 'Response stream failure returned the fixed 500 ErrorBody');
  } finally {
    await listener.close();
  }
}

function authOverflow(): void {
  const now = Date.parse(CLOCK);
  const failures = new PrefixLimit(2, 3_600_000, 'block-new');
  failures.record('first', now);
  failures.record('first', now);
  failures.record('second', now);
  for (let i = 2; i < 50_000; i++) {
    const prefix = `fixture-prefix-${i}`;
    failures.record(prefix, now);
    failures.record(prefix, now);
  }
  assert.throws(() => failures.record('new', now), { code: 'rate_limited' });
  assert.throws(() => failures.check('first', now), { code: 'rate_limited' });
  failures.record('second', now);
  assert.throws(() => failures.check('new', now), { code: 'rate_limited' });
  assert.throws(() => failures.check('second', now + 3_599_999), { code: 'rate_limited' });
  failures.record('new', now + 3_600_000);
  failures.check('first', now + 3_600_000);
  note('E9', 'Auth overflow preserved blocked prefixes at the 50,000-prefix cap until the hour rolled over');
}

const temp = await mkdtemp(join(tmpdir(), 'wom-service-smoke-'));
const artifact = new URL('../artifacts/', import.meta.url);
const db = (id: string) => join(temp, `${id}.sqlite`);
try {
  await launch(db('start'));
  await identity(db('identity'));
  await registrationModes(db('modes'));
  await replacement(db('replace'));
  await weighting(db('weights'), db('cache'));
  await exactHalf(db('rounding'));
  await retentionAndClocks(db('retention'), db('retained-backup'));
  await cheapAggregations(db('budget-cheap'));
  await aggregationBudget(db('budget-time'));
  await breakdownOrdering(db('breakdown'));
  await breakdownCutoff(db('cutoff'));
  await httpEdges(db('edges'), db('proxy'));
  authOverflow();
  await responseWriteFailure(db('unopened'));
  const store = openStore(db('weights'));
  try { await admin.backup(store, db('backup')); } finally { store.close(); }
  assert.deepEqual(sql(db('backup'), 'SELECT count(*) AS n FROM reviews'), sql(db('weights'), 'SELECT count(*) AS n FROM reviews'));
  assert.throws(() => withStore(db('backup'), (store) => admin.createInvite(store, 'none', 1)),
    (err) => err instanceof WomError && err.code === 'invalid_request');
  const future = new DatabaseSync(db('backup'));
  try { future.exec("UPDATE meta SET value = '999' WHERE key = 'schema_version'"); } finally { future.close(); }
  assert.throws(() => withStore(db('backup'), () => {}), (err) => err instanceof WomError && err.code === 'internal');
  note('service', 'passed E3, E4, E5, E6, E9 HTTP scenarios; consistent SQLite backup and unknown-schema startup refusal verified');
} catch (cause) {
  transcript.push({ scenario: 'service', status: 'failed' });
  if (cause instanceof Error) console.error(redact(cause.stack ?? cause.name));
  process.exitCode = 1;
} finally {
  await rm(temp, { recursive: true, force: true });
  await mkdir(artifact, { recursive: true });
  await writeFile(new URL('smoke.jsonl', artifact), transcript.map((row, i) => redact(JSON.stringify({ seq: i + 1, ...row as object }))).join('\n') + '\n');
  console.log('transcript: packages/service/artifacts/smoke.jsonl');
}

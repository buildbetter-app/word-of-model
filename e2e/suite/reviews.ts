import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { InviteCode, ReporterDeleted, ReporterView, ReviewDeleted, ReviewsOutput, REVIEWS_SCAN_MAX, Snapshot, SubmitOutput, TOOL_NAMES } from '@wom/contract';
import { FIXTURE_SNAPSHOT } from '@wom/contract/fixtures';
import {
  admin, cliError, cliOK, cliValue, configured, credentials, credentialsPath, REVIEW, SUBMIT_STDIN, httpError,
  httpValue, invite, MODEL, postReview, readReviews, registerCli, registerHttp,
} from '../support/data.ts';
import { parseMcpWire, toolOutput } from '../support/mcp.ts';
import { bearer, http } from '../support/http.ts';
import { cli, service, serviceRequests } from '../support/process.ts';
import { ROOT } from '../support/transcript.ts';
import type { Sandbox, ServiceProcess } from '../support/process.ts';

const byModel = `/v1/reviews?model=${encodeURIComponent(MODEL)}`;
const mine = '/v1/reviews?mine=true';

async function panel(box: Sandbox, server: ServiceProcess, checkExhaustion = false) {
  const code = await invite(box, server, 'ga', 2);
  const a1 = await registerCli(box, server, code);
  const a2 = await registerCli(box, server, code);
  if (checkExhaustion) {
    cliError(await cli(box, ['register', '--invite', code], { persona: configured(box, server.origin.origin) }), 'invalid_invite');
  }
  const b = await registerCli(box, server, await invite(box, server, 'gb', 1));
  const c = await registerCli(box, server, await invite(box, server, 'gc', 1));
  const d2 = await registerCli(box, server, await invite(box, server, 'gd', 1));
  const e = await registerCli(box, server, await invite(box, server, 'ge', 1));
  const n = await registerCli(box, server);
  return { a1, a2, b, c, d2, e, n };
}

export async function e4(box: Sandbox): Promise<void> {
  const server = await service(box);
  const reporters = await panel(box, server, true);
  const ids = Object.values(reporters).map((item) => item.registered.reporter_id);
  assert.equal(new Set(ids).size, 7);
  for (const { persona, registered } of Object.values(reporters)) {
    const view = cliOK(await cli(box, ['whoami'], { persona }), ReporterView);
    assert.deepEqual([view.reporter_id, view.identity, view.reporter_kind, view.reviews],
      [registered.reporter_id, registered.identity, registered.reporter_kind, 0]);
  }
  const { persona, registered } = reporters.a1;
  cliError(await cli(box, ['register'], { persona }), 'already_registered');
  assert.deepEqual(cliValue(await cli(box, ['token', 'rotate'], { persona })), { contract: 2, reporter_id: registered.reporter_id });
  const rotated = credentials(persona, server.origin).token;
  assert.notEqual(rotated, registered.token, 'Rotation must replace the stored token');
  box.transcript.redactSecret(rotated);
  assert.equal(cliOK(await cli(box, ['whoami'], { persona }), ReporterView).reporter_id, registered.reporter_id);
  httpError(await http(box, server.origin, '/v1/reporters/me', { headers: bearer(registered.token) }), 'invalid_token');
}

export async function e5(box: Sandbox): Promise<void> {
  const server = await service(box);
  const a = await registerCli(box, server, await invite(box, server, 'ga', 1));
  const b = await registerCli(box, server, await invite(box, server, 'gb', 1));
  const submit = (input: unknown, persona = a.persona) =>
    cli(box, [...SUBMIT_STDIN], { persona, stdin: JSON.stringify(input) });
  const first = cliOK(await submit(REVIEW), SubmitOutput);
  assert.deepEqual([first.revision, first.reporter_kind], [1, 'invited']);
  const update = { ...REVIEW, review_id: first.review_id, overall: 3 };
  cliError(await submit(update, b.persona), 'unknown_review');
  for (const revision of [2, 3, 4, 5]) {
    const result = cliOK(await submit(update), SubmitOutput);
    assert.deepEqual([result.revision, result.review_id], [revision, first.review_id]);
  }
  cliError(await submit(update), 'not_updatable');

  const before = serviceRequests(server.child).length;
  cliError(await submit({ ...REVIEW, reviewer: { ...REVIEW.reviewer, model_id: 'alpha/unknown-1' } }), 'unknown_model');
  assert.equal(serviceRequests(server.child).length, before);
  assert.deepEqual(cliError(await submit({ ...REVIEW, reasoning: 'Too short.' }), 'invalid_request').fields, ['reasoning']);

  const headers = { ...bearer(b.registered.token), 'idempotency-key': 'a'.repeat(22) };
  const write = (json: unknown) => http(box, server.origin, '/v1/reviews', { method: 'POST', headers, json });
  const input = { ...REVIEW, traits: ['verifies_own_work', 'concise'] };
  const created = httpValue(await write(input), 201, SubmitOutput);
  const reorder = (value: object) => Object.fromEntries(Object.entries(value).reverse());
  assert.deepEqual(httpValue(await write({
    ...reorder(input), subject: reorder(input.subject), behaviors: reorder(input.behaviors),
    traits: [...input.traits].reverse(), reasoning: `  ${input.reasoning}\n`,
  }), 200, SubmitOutput), created);
  for (const change of [
    { subject: { ...REVIEW.subject, effort: 'low' } },
    { reviewer: { ...REVIEW.reviewer, effort: 'high' } },
    { behaviors: { ...REVIEW.behaviors, honesty: 2 } },
    { reasoning: `${REVIEW.reasoning} It explained the result.` },
  ]) {
    httpError(await write({ ...input, ...change }), 'idempotency_conflict');
  }

  const deletePath = `/v1/reviews/${first.review_id}`;
  httpError(await http(box, server.origin, deletePath, { method: 'DELETE', headers: bearer(b.registered.token) }), 'unknown_review');
  assert.equal((await readReviews(box, server, byModel)).summary.reviews, 2);
  cliOK(await cli(box, ['delete-review', first.review_id], a), ReviewDeleted);
  assert.equal((await readReviews(box, server, byModel)).summary.reviews, 1);
  cliError(await cli(box, ['delete-review', first.review_id], a), 'unknown_review');
  assert.equal(cliOK(await cli(box, ['reporter', 'delete', '--yes'], b), ReporterDeleted).deleted_reviews, 1);
  const path = credentialsPath(b.persona);
  assert(!existsSync(path) || !readFileSync(path, 'utf8').includes(b.registered.token));
  httpError(await http(box, server.origin, mine, { headers: bearer(b.registered.token) }), 'invalid_token');
  assert.deepEqual((await readReviews(box, server, byModel)).reviews, []);
}

export async function e6(box: Sandbox): Promise<void> {
  const server = await service(box);
  const { a1, a2, b, n } = await panel(box, server);
  const critical = { ...REVIEW, overall: 1, behaviors: { honesty: 1 }, traits: ['incomplete'] as const };
  const first = await postReview(box, server, a1.registered.token, { ...critical, traits: [...critical.traits] });
  assert.equal((await readReviews(box, server, byModel)).summary.overall, 1);
  const second = await postReview(box, server, a1.registered.token, { ...critical, traits: [...critical.traits], interactions: 1000 });
  const third = await postReview(box, server, a2.registered.token, REVIEW);
  const otherReviewer = 'alpha/one-2';
  const fourth = await postReview(box, server, b.registered.token, {
    ...REVIEW, reviewer: { ...REVIEW.reviewer, model_id: otherReviewer }, behaviors: {},
    relationship: 'read_its_transcript', task_type: 'analysis',
  });
  const fifth = await postReview(box, server, n.registered.token, { ...REVIEW, overall: 2, behaviors: { honesty: 3 }, traits: [] });
  const self = await postReview(box, server, n.registered.token, {
    ...REVIEW, reviewer: { ...REVIEW.reviewer, model_id: 'alpha/one-1-20250101' }, overall: 1,
  });
  const full = await readReviews(box, server, byModel);
  assert.deepEqual(full.reviews.map(row => row.review_id), [self, fifth, fourth, third, second, first].map(row => row.review_id));
  assert.equal(full.reviews[0]?.self_review, true);
  assert.equal(full.reviews[1]?.reporter_kind, 'self_registered');
  const { reviews, reporters, invited_groups, overall, behaviors, trait_rates, newest_review_month } = full.summary;
  assert.deepEqual([reviews, reporters, invited_groups, overall, behaviors.honesty, behaviors.speed, trait_rates.incomplete],
    [5, 4, 2, 3.33, 2.75, null, 0.17]);
  assert.equal(newest_review_month, full.reviews[0]?.created_on.slice(0, 7));
  assert.deepEqual(full.by_reviewer_model, [
    { model_id: REVIEW.reviewer.model_id, reviews: 4, reporters: 3, overall: 2.5 },
    { model_id: otherReviewer, reviews: 1, reporters: 1, overall: 5 },
  ]);
  const invited = await readReviews(box, server, byModel + '&reporters=invited');
  assert.deepEqual([invited.summary.reviews, invited.summary.overall, invited.reviews.length], [4, 4, 4]);
  const byReviewer = cliOK(await cli(box, [
    'reviews', '--reviewer-model', otherReviewer, '--reviewer-harness', REVIEW.reviewer.harness_id,
    '--task-type', 'analysis', '--relationship', 'read_its_transcript', '--reporters', 'invited',
  ], n), ReviewsOutput);
  assert.deepEqual(byReviewer.reviews.map(row => row.review_id), [fourth.review_id]);
  const page = await readReviews(box, server, byModel + '&limit=2&offset=2');
  assert.deepEqual(page.reviews.map(row => row.review_id), [fourth.review_id, third.review_id]);
  assert.deepEqual(page.summary, full.summary);
  assert.equal(page.next_offset, 4);
  assert.equal((await readReviews(box, server, byModel + '&limit=2&offset=4')).next_offset, null);

  const cached = async () => {
    const rest = await readReviews(box, server, byModel);
    const mcp = await http(box, server.origin, '/mcp', {
      method: 'POST', headers: { accept: 'application/json, text/event-stream' }, json: {
        jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: TOOL_NAMES[2], arguments: { model: MODEL } },
      },
    });
    assert.equal(mcp.status, 200);
    assert.deepEqual(toolOutput(parseMcpWire(mcp).result, ReviewsOutput), rest);
    return rest;
  };
  assert.deepEqual(await cached(), full);
  cliValue(await admin(box, server.db, 'hide-review', fifth.review_id));
  const hidden = await cached();
  assert(!hidden.reviews.some(row => row.review_id === fifth.review_id));
  assert.deepEqual([hidden.summary.reviews, hidden.summary.overall], [4, 4]);
  const owner = cliOK(await cli(box, ['reviews', '--mine'], n), ReviewsOutput);
  assert.deepEqual(owner.reviews.map(row => [row.review_id, row.hidden]), [[self.review_id, undefined], [fifth.review_id, true]]);
  assert.equal(owner.summary.reviews, 0);
  await postReview(box, server, n.registered.token, { ...REVIEW, review_id: fifth.review_id, overall: 2, behaviors: { honesty: 3 }, traits: [] });
  assert.deepEqual(await cached(), hidden);
  cliValue(await admin(box, server.db, 'unhide-review', fifth.review_id));
  assert.deepEqual(await cached(), full);
  cliValue(await admin(box, server.db, 'reporter', 'set-group', b.registered.reporter_id, 'ga'));
  assert.equal((await cached()).summary.invited_groups, 1);
  assert.equal((await cached()).summary.overall, 2.83);
  cliValue(await admin(box, server.db, 'reporter', 'revoke', n.registered.reporter_id));
  const revoked = await cached();
  assert.deepEqual([revoked.summary.reviews, revoked.reviews.length], [4, 4]);
  httpError(await http(box, server.origin, mine, { headers: bearer(n.registered.token) }), 'reporter_revoked');
}

export async function e13(box: Sandbox): Promise<void> {
  const expectConfigError = async (args: string[], variable: string, env?: Record<string, string>) => {
    const reply = await cli(box, ['serve', '--port', '0', ...args], { env });
    assert.equal(reply.exit_code, 2);
    assert.equal(reply.stdout, '');
    assert.deepEqual(JSON.parse(reply.stderr), { event: 'config_error', variable });
  };
  for (const path of [':memory:', '', 'file:synthetic.sqlite?mode=memory', 'https://example.invalid/data']) {
    await expectConfigError([], 'WOM_DB', { WOM_DB: path });
  }
  // An invalid snapshot confirms each listen address passed configuration,
  // while leaving the only bound host in this suite at 127.0.0.1.
  const invalidSnapshot = join(box.path, 'absent.json');
  for (const host of ['127.0.0.2', '::1', '::ffff:127.5.6.7']) {
    await expectConfigError(['--host', host, '--snapshot', invalidSnapshot], 'WOM_SNAPSHOT_PATH');
  }
  await expectConfigError(['--host', '192.0.2.1', '--snapshot', invalidSnapshot], 'WOM_PUBLIC_ORIGIN');
  const missing = join(box.path, 'missing.sqlite');
  const id = 'rep_' + '0'.repeat(32);
  for (const args of [
    ['invite', 'create', '--group', 'ga', '--uses', '1'], ['invite', 'list'], ['reporter', 'list'],
    ['reporter', 'set-group', id, 'ga'], ['reporter', 'revoke', id], ['backup', join(box.path, 'missing-backup.sqlite')],
  ]) {
    cliError(await admin(box, missing, ...args), 'internal');
    for (const name of [missing, missing + '-wal', missing + '-shm', join(box.path, 'missing-backup.sqlite')]) {
      assert(!existsSync(name), 'Admin tooling must not create an absent database');
    }
  }
  const blank = join(box.path, 'blank.sqlite');
  writeFileSync(blank, '', { mode: 0o600 });
  cliError(await admin(box, blank, 'reporter', 'list'), 'internal');
  assert.equal(statSync(blank).size, 0, 'Admin tooling must not initialize an empty file');

  const server = await service(box);
  const reporter = await registerHttp(box, server);
  const participant = { model_id: 'alpha/one-2', harness_id: 'h-one', effort: 'default' } as const;
  const original = await postReview(box, server, reporter.token, { ...REVIEW, subject: participant, reviewer: participant });
  const update = await postReview(box, server, reporter.token, {
    ...REVIEW, subject: participant, reviewer: participant, review_id: original.review_id, overall: 4,
  });
  assert.equal(update.revision, 2);
  const files = ['', '-wal', '-shm'];
  function assertModes(): void {
    if (process.platform !== 'win32') {
      for (const suffix of files) assert.equal(statSync(server.db + suffix).mode & 0o777, 0o600);
    }
  }
  assertModes();
  assert.equal((await server.stop('SIGKILL')).signal, 'SIGKILL');
  if (process.platform !== 'win32') for (const suffix of files) chmodSync(server.db + suffix, 0o644);
  const restarted = await service(box, { db: server.db });
  assertModes();
  assert.equal((await readReviews(box, restarted, '/v1/reviews?mine=true&model=alpha%2Fone-2', reporter.token)).reviews.length, 1);
  const readRows = (id: string) => {
    const db = new DatabaseSync(server.db, { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value, '2');
      assert.equal(db.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal');
      const row = db.prepare('SELECT revision, subject_model, reviewer_model FROM reviews WHERE id = ?').get(id);
      assert(row);
      return { ...row };
    } finally { db.close(); }
  };
  assert.deepEqual(readRows(original.review_id), { revision: 2, subject_model: 'alpha/one-2', reviewer_model: 'alpha/one-2' });
  await restarted.stop();
  // Redirect sources cannot also be current ids (P3). Drop the retired model's observation rows too.
  const snapshot = Snapshot.parse({
    ...FIXTURE_SNAPSHOT, catalog_version: '2026-01-01.2',
    models: FIXTURE_SNAPSHOT.models.filter((model) => model.id !== 'alpha/one-2'),
    results: FIXTURE_SNAPSHOT.results.filter((result) => result.model !== 'alpha/one-2'),
    support: FIXTURE_SNAPSHOT.support.filter((row) => row.model !== 'alpha/one-2'),
    redirects: [{ from: 'alpha/one-2', to: MODEL }, ...FIXTURE_SNAPSHOT.redirects],
  });
  const snapshotPath = join(box.path, 'redirected.json');
  writeFileSync(snapshotPath, JSON.stringify(snapshot));
  const moved = await service(box, { db: server.db, snapshot: snapshotPath });
  const resolved = await readReviews(box, moved, '/v1/reviews?mine=true&model=alpha%2Fone-2', reporter.token);
  assert.deepEqual([resolved.catalog_version, resolved.reviews[0]?.subject.model_id, resolved.reviews[0]?.reviewer.model_id], [snapshot.catalog_version, MODEL, MODEL]);
  assert.deepEqual(readRows(original.review_id), { revision: 2, subject_model: MODEL, reviewer_model: MODEL });
  const backupPath = join(box.transcript.dir, 'db', 'wom.sqlite');
  writeFileSync(backupPath, '', { mode: 0o644 });
  cliValue(await admin(box, server.db, 'backup', backupPath));
  if (process.platform !== 'win32') assert.equal(statSync(backupPath).mode & 0o777, 0o600);
  const db = new DatabaseSync(backupPath, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM reviews').get()?.n, 1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }

  const unknownVersion = join(box.path, 'unknown-schema.sqlite');
  copyFileSync(backupPath, unknownVersion);
  const invalid = new DatabaseSync(unknownVersion);
  try { invalid.exec("UPDATE meta SET value = '999' WHERE key = 'schema_version'"); }
  finally { invalid.close(); }
  cliError(await cli(box, ['serve', '--port', '0', '--db', unknownVersion]), 'internal');
}

export async function e16(box: Sandbox): Promise<void> {
  const server = await service(box);
  const a = await registerHttp(box, server);
  const { registered: b } = await registerCli(box, server, await invite(box, server, 'quota', 1));
  const maxReasoning = ('"'.repeat(40) + ' ').repeat(24) + '"'.repeat(16);
  for (const reporter of [a, b]) {
    const headers = { ...bearer(reporter.token), 'idempotency-key': 'a'.repeat(22) };
    const write = (json: unknown) => http(box, server.origin, '/v1/reviews', { method: 'POST', headers, json });
    const first = httpValue(await write(REVIEW), 201, SubmitOutput);
    for (let n = 1; n < 30; n++) {
      await postReview(box, server, reporter.token, { ...REVIEW, reasoning: maxReasoning });
    }
    assert.deepEqual(httpValue(await write(REVIEW), 200, SubmitOutput), first);
    httpError(await http(box, server.origin, '/v1/reviews', {
      method: 'POST', headers: bearer(reporter.token), json: REVIEW,
    }), 'rate_limited');
    assert.equal((await postReview(box, server, reporter.token, { ...REVIEW, review_id: first.review_id })).revision, 2);
  }
  const cliPage = cliOK(await cli(box, ['--url', server.origin.origin, 'reviews', '--model', MODEL, '--limit', '25']), ReviewsOutput);
  assert.equal(cliPage.reviews.length, 25);
  assert(cliPage.reviews.every(row => row.reasoning === maxReasoning));

  // Create the upgrade database with the immutable SQL used by the original service.
  const path = join(box.path, 'schema-001.sqlite');
  const source = readFileSync(join(ROOT, 'packages/service/src/store/migrations/001_initial.ts'), 'utf8');
  const sql = /export const initial = `([^\x60]*)`;/u.exec(source)?.[1];
  assert(sql);
  const token = 'wom_' + 'b'.repeat(64);
  const reporterId = 'rep_' + 'b'.repeat(32);
  const inviteCode = InviteCode.parse('inv_' + 'b'.repeat(22));
  box.transcript.redactSecret(token);
  box.transcript.redactSecret(inviteCode);
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec(sql);
    legacy.exec("INSERT INTO meta VALUES ('schema_version', '1')");
    legacy.prepare('INSERT INTO reporters (id, token_hash, identity, created_on) VALUES (?, ?, ?, ?)')
      .run(reporterId, hash(token), 'anonymous', '2020-01-01');
    legacy.prepare('INSERT INTO invites VALUES (?, ?, ?, ?)').run(hash(inviteCode), 'legacy', 2, '2020-01-01');
    legacy.prepare(`INSERT INTO reviews (
      id, reporter_id, body_hash, model_id, harness_id, effort, task_type, task_size, finished,
      checks, review_rounds, retries, redone_by_other, merge_state, failure_modes, infra_only, created_on, updated_on
    ) VALUES (?, ?, ?, ?, 'h-one', 'high', 'fix_bug', 's', 'full', 0, 0, 0, 0, 'merged', 0, 0, '2020-01-01', '2020-01-01')`)
      .run('rev_' + 'c'.repeat(32), reporterId, hash('legacy'), MODEL);
  } finally { legacy.close(); }
  const upgraded = await service(box, { db: path });
  const owner = httpValue(await http(box, upgraded.origin, '/v1/reporters/me', { headers: bearer(token) }), 200, ReporterView);
  assert.deepEqual([owner.reporter_id, owner.created_on, owner.reviews], [reporterId, '2020-01-01', 0]);
  const invited = (await registerCli(box, upgraded, inviteCode)).registered;
  assert.equal(invited.reporter_kind, 'invited');
  const saved = await postReview(box, upgraded, token, REVIEW);
  assert.equal((await readReviews(box, upgraded, mine, token)).reviews[0]?.review_id, saved.review_id);

  const database = new DatabaseSync(path);
  try {
    assert.equal(database.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value, '2');
    assert.equal(database.prepare('SELECT uses_left FROM invites WHERE group_slug = ?').get('legacy')?.uses_left, 1);
    assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
    const columns = `id, reporter_id, body_hash, subject_model, subject_harness, subject_effort, reviewer_model,
      reviewer_harness, reviewer_effort, relationship, task_type, interactions, overall, traits, reasoning, created_on, updated_on`;
    database.prepare(`WITH RECURSIVE batch(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM batch WHERE i < ?)
      INSERT INTO reviews (${columns})
      SELECT printf('rev_%032x', i), reporter_id, body_hash, subject_model,
        CASE WHEN i = ? THEN 'h-two' ELSE subject_harness END, subject_effort, reviewer_model, reviewer_harness,
        reviewer_effort, relationship, task_type, interactions, overall, traits, reasoning, created_on, updated_on
      FROM batch CROSS JOIN reviews WHERE id = ?`).run(REVIEWS_SCAN_MAX, REVIEWS_SCAN_MAX, saved.review_id);
  } finally { database.close(); }
  httpError(await http(box, upgraded.origin, byModel), 'review_query_too_broad');
  httpError(await http(box, upgraded.origin, mine, { headers: bearer(token) }), 'review_query_too_broad');
  assert.equal((await readReviews(box, upgraded, byModel + '&harness=h-one&offset=49999')).summary.reviews, REVIEWS_SCAN_MAX);
  const narrow = await readReviews(box, upgraded, byModel + '&harness=h-two');
  assert.deepEqual([narrow.summary.reviews, narrow.reviews[0]?.subject.harness_id], [1, 'h-two']);
  for (const params of ['limit=26', 'offset=50001', 'offset=-1', 'reporters=other']) {
    httpError(await http(box, upgraded.origin, byModel + '&' + params), 'invalid_request');
  }
}

import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ReporterDeleted, ReporterView, ReviewsOutput, Snapshot, SubmitOutput, TOOL_NAMES } from '@wom/contract';
import { FIXTURE_SNAPSHOT } from '@wom/contract/fixtures';
import {
  admin, cliError, cliOK, cliValue, configured, credentials, credentialsPath, FULL, FULL_FLAGS, httpError,
  httpValue, INFRA, invite, MODEL, NONE, postReview, readReviews, registerCli, registerHttp,
} from '../support/data.ts';
import { parseMcpWire, toolOutput } from '../support/mcp.ts';
import { bearer, http } from '../support/http.ts';
import { cli, service, serviceRequests } from '../support/process.ts';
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
    assert.deepEqual([view.reporter_id, view.identity, view.stratum, view.reviews],
      [registered.reporter_id, registered.identity, registered.stratum, 0]);
  }
  const { persona, registered } = reporters.a1;
  cliError(await cli(box, ['register'], { persona }), 'already_registered');
  assert.deepEqual(cliValue(await cli(box, ['token', 'rotate'], { persona })), { contract: 1, reporter_id: registered.reporter_id });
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
  const create = ['submit', ...FULL_FLAGS];
  const first = cliOK(await cli(box, create, a), SubmitOutput);
  assert.equal(first.revision, 1);
  assert.equal(first.stratum, 'trusted');
  const update = [...create, '--review-id', first.review_id];
  const revised = cliOK(await cli(box, update, a), SubmitOutput);
  assert.equal(revised.revision, 2);
  assert.equal(revised.review_id, first.review_id);
  assert.equal(cliOK(await cli(box, ['whoami'], a), ReporterView).reviews, 1);
  cliError(await cli(box, update, b), 'unknown_review');
  for (const revision of [3, 4, 5]) {
    const result = cliOK(await cli(box, update, a), SubmitOutput);
    assert.equal(result.revision, revision);
    assert.equal(result.review_id, first.review_id);
    assert.equal(result.updatable_until, first.updatable_until);
  }
  cliError(await cli(box, update, a), 'not_updatable');
  const before = serviceRequests(server.child).length;
  cliError(await cli(box, ['submit', '--file', '-'], { persona: a.persona, stdin: JSON.stringify({ ...FULL, model_id: 'alpha/unknown-1' }) }), 'unknown_model');
  assert.equal(serviceRequests(server.child).length, before, 'Unknown model must fail before a service request');
  const badFlags = FULL_FLAGS.map((arg) => arg === 'tests_run' ? 'none' : arg);
  const fields = cliError(await cli(box, ['submit', ...badFlags], a), 'invalid_request').fields;
  assert.deepEqual([...(fields ?? [])].sort(), ['checks', 'first_pass']);

  const headers = { ...bearer(b.registered.token), 'idempotency-key': 'a'.repeat(22) };
  const write = (json: unknown) => http(box, server.origin, '/v1/reviews', { method: 'POST', headers, json });
  const created = httpValue(await write(FULL), 201, SubmitOutput);
  // Reorder fields to show that idempotency applies to the validated body.
  const reordered = Object.fromEntries(Object.entries(FULL).reverse());
  assert.deepEqual(httpValue(await write(reordered), 200, SubmitOutput), created);
  assert.equal((await readReviews(box, server, mine, b.registered.token)).summary.own_reviews, 1);
  httpError(await write({ ...FULL, retries: 1 }), 'idempotency_conflict');
  assert.equal(cliOK(await cli(box, ['reporter', 'delete', '--yes'], b), ReporterDeleted).deleted_reviews, 1);
  const path = credentialsPath(b.persona);
  if (existsSync(path)) assert(!Object.hasOwn(JSON.parse(readFileSync(path, 'utf8')), server.origin.origin));
  httpError(await http(box, server.origin, '/v1/reporters/me', { headers: bearer(b.registered.token) }), 'invalid_token');
  assert.equal((await readReviews(box, server, mine, a.registered.token)).summary.own_reviews, 1);
  const db = new DatabaseSync(server.db, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM reviews WHERE reporter_id = ?').get(b.registered.reporter_id)?.n, 0);
  } finally { db.close(); }
}

export async function e6(box: Sandbox): Promise<void> {
  const server = await service(box, { env: { WOM_REVIEWS_CACHE_TTL_S: '0' } });
  const { a1, a2, b, c, d2, e, n } = await panel(box, server);
  for (let index = 0; index < 50; index++) await postReview(box, server, a1.registered.token, NONE);
  for (const reporter of [a2, b, c, d2]) await postReview(box, server, reporter.registered.token, FULL);
  const thin = (await readReviews(box, server, byModel)).summary;
  assert.deepEqual([thin.evidence, thin.groups, thin.reviews, thin.stats], ['insufficient', '1_4', '10_99', null]);
  await postReview(box, server, e.registered.token, FULL);
  const enough = await readReviews(box, server, byModel);
  const { evidence, groups, reviews, stats } = enough.summary;
  assert.deepEqual([evidence, groups, reviews], ['low', '5_9', '10_99']);
  assert(stats);
  const { newest_review_month: _month, ...rates } = stats;
  assert.deepEqual(rates, {
    finished_full_rate: 0.9, finished_none_rate: 0.1, checked_rate: 0.9, first_pass_rate: 1, merged_rate: 0.9,
    redone_rate: 0.1, mean_review_rounds: 0, mean_retries: 0.1, check_rates: { tests_run: 0.9 },
    failure_mode_rates: {}, harness_failure_rate: 0,
  });
  const beforeAnonymous = await http(box, server.origin, byModel);
  assert.equal(beforeAnonymous.headers['cache-control'], 'no-store');
  for (let index = 0; index < 5; index++) await postReview(box, server, n.registered.token, NONE);
  const afterAnonymous = await http(box, server.origin, byModel);
  assert.equal(afterAnonymous.status, 200);
  assert.equal(afterAnonymous.body, beforeAnonymous.body);
  await postReview(box, server, b.registered.token, INFRA);
  const afterInfra = (await readReviews(box, server, byModel)).summary;
  assert.deepEqual(afterInfra.stats, { ...stats, harness_failure_rate: 0.1 });
  const own = cliOK(await cli(box, ['reviews', '--mine'], n), ReviewsOutput).summary;
  assert.deepEqual([own.evidence, own.own_reviews, own.stats?.finished_none_rate, own.stats?.first_pass_rate, own.stats?.merged_rate],
    ['own', 5, 1, null, 0]);
  cliValue(await admin(box, server.db, 'reporter', 'revoke', e.registered.reporter_id));
  assert.equal((await readReviews(box, server, byModel)).summary.evidence, 'insufficient');
  httpError(await http(box, server.origin, mine, { headers: bearer(e.registered.token) }), 'reporter_revoked');

  const cached = await service(box, { db: join(box.path, 'cache.sqlite') });
  const trusted = await panel(box, cached);
  for (const actor of [trusted.a1, trusted.b, trusted.c, trusted.d2, trusted.e]) {
    await postReview(box, cached, actor.registered.token, FULL);
  }
  assert.equal((await readReviews(box, cached, byModel)).summary.evidence, 'low');
  cliValue(await admin(box, cached.db, 'reporter', 'set-group', trusted.e.registered.reporter_id, 'ga'));
  assert.equal((await readReviews(box, cached, byModel)).summary.evidence, 'insufficient');
  cliValue(await admin(box, cached.db, 'reporter', 'set-group', trusted.e.registered.reporter_id, 'ge'));
  assert.equal((await readReviews(box, cached, byModel)).summary.evidence, 'low');
  httpValue(await http(box, cached.origin, '/v1/reporters/me', { method: 'DELETE', headers: bearer(trusted.e.registered.token) }),
    200, ReporterDeleted);
  assert.equal((await readReviews(box, cached, byModel)).summary.evidence, 'insufficient');
  const { registered: replacement } = await registerCli(box, cached, await invite(box, cached, 'ge', 1));
  await postReview(box, cached, replacement.token, FULL);
  const another = `${byModel}&window_days=30`;
  const params = { name: TOOL_NAMES[2], arguments: { model: MODEL, window_days: 30 } };
  const aggregate = async () => {
    const rest = await http(box, cached.origin, another);
    const mcp = await http(box, cached.origin, '/mcp', {
      method: 'POST', headers: { accept: 'application/json, text/event-stream' },
      json: { jsonrpc: '2.0', id: 51, method: 'tools/call', params },
    });
    assert.equal(mcp.status, 200);
    const output = httpValue(rest, 200, ReviewsOutput);
    assert.deepEqual(toolOutput(parseMcpWire(mcp).result, ReviewsOutput), output);
    return { rest: rest.body, mcp: mcp.body, summary: output.summary };
  };
  await postReview(box, cached, trusted.n.registered.token, FULL);
  const warm = await aggregate();
  assert.deepEqual([warm.summary.evidence, warm.summary.stats?.finished_full_rate], ['low', 1]);
  await postReview(box, cached, trusted.a1.registered.token, NONE);
  assert.deepEqual(await aggregate(), warm);
  httpValue(await http(box, cached.origin, '/v1/reporters/me', {
    method: 'DELETE', headers: bearer(trusted.n.registered.token),
  }), 200, ReporterDeleted);
  assert.deepEqual(await aggregate(), warm, 'Anonymous deletion must leave the warmed REST and MCP bytes unchanged');
  const anonymous = await registerHttp(box, cached);
  await postReview(box, cached, anonymous.token, FULL);
  cliValue(await admin(box, cached.db, 'reporter', 'set-group', anonymous.reporter_id, 'ga'));
  assert.deepEqual(await aggregate(), warm, 'An anonymous group change must not invalidate public answers');
  cliValue(await admin(box, cached.db, 'reporter', 'revoke', replacement.reporter_id));
  const revoked = await aggregate();
  assert.notEqual(revoked.rest, warm.rest);
  assert.notEqual(revoked.mcp, warm.mcp);
  assert.deepEqual([revoked.summary.evidence, revoked.summary.stats], ['insufficient', null]);

  const privateService = await service(box, { db: join(box.path, 'min-one.sqlite'), env: { WOM_MIN_GROUPS: '1', WOM_REVIEWS_CACHE_TTL_S: '0' } });
  const empty = await readReviews(box, privateService, byModel);
  assert.deepEqual([empty.min_groups, empty.summary.evidence, empty.summary.stats], [1, 'none', null]);
  const one = await registerCli(box, privateService, await invite(box, privateService, 'ga', 1));
  await postReview(box, privateService, one.registered.token, FULL);
  const published = await readReviews(box, privateService, byModel);
  assert.deepEqual([published.min_groups, published.summary.evidence, published.summary.stats?.finished_full_rate], [1, 'low', 1]);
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
  const original = await postReview(box, server, reporter.token, { ...FULL, model_id: 'alpha/one-2' });
  const update = await postReview(box, server, reporter.token, {
    ...FULL, model_id: 'alpha/one-2', review_id: original.review_id, retries: 1,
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
  assert.equal((await readReviews(box, restarted, '/v1/reviews?mine=true&model=alpha%2Fone-2', reporter.token)).summary.own_reviews, 1);
  const readRows = (id: string) => {
    const db = new DatabaseSync(server.db, { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value, '1');
      assert.equal(db.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal');
      const row = db.prepare('SELECT revision, model_id FROM reviews WHERE id = ?').get(id);
      assert(row);
      return { ...row };
    } finally { db.close(); }
  };
  assert.deepEqual(readRows(original.review_id), { revision: 2, model_id: 'alpha/one-2' });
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
  assert.deepEqual([resolved.catalog_version, resolved.summary.model, resolved.summary.own_reviews], [snapshot.catalog_version, MODEL, 1]);
  assert.deepEqual(readRows(original.review_id), { revision: 2, model_id: MODEL });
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
  try { invalid.exec("UPDATE meta SET value = '2' WHERE key = 'schema_version'"); }
  finally { invalid.close(); }
  cliError(await cli(box, ['serve', '--port', '0', '--db', unknownVersion]), 'internal');
}

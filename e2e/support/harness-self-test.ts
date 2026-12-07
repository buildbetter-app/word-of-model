// Standalone harness verification. It never substitutes a double for pnpm e2e.
// Failure modes: a child inherits configuration, offline code attempts I/O,
// a secret survives artifact masking, a transport is not actually crossed,
// an unknown registry id passes the leaf walk, or a marker exception is broad.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Health, LookupOutput, ReviewsOutput, SubmitOutput } from '@wom/contract';
import { CANNED_REGISTERED, FIXTURE_SNAPSHOT } from '@wom/contract/fixtures';
import { assertCanaries } from './canary.ts';
import { cliValue, configured, REVIEW, HARNESS, httpValue, MODEL } from './data.ts';
import { http } from './http.ts';
import { walkTranscript } from './leaf-walk.ts';
import { assertServerInfo, assertToolList, remote, REQUEST_OPTIONS, stdio, toolOutput } from './mcp.ts';
import { cli, Sandbox, service } from './process.ts';
import { CANARY, cannedReply, FOREIGN_MODEL, GET_ONLY_CASES, HOSTILE_CASES, hostileReply, recordingStub, SAFE_CANARY } from './stubs.ts';
import type { HostileCase } from './stubs.ts';
import { ROOT, Transcript } from './transcript.ts';
import type { ScenarioResult, Step } from './transcript.ts';

const child = fileURLToPath(new URL('./harness-self-test-child.ts', import.meta.url));
const preload = fileURLToPath(new URL('./no-network.mjs', import.meta.url));
const trace = new Transcript();
const box = new Sandbox('harness', child, trace);
const parentValue = process.env.E2E_PARENT_ONLY;
process.env.E2E_PARENT_ONLY = 'must-not-reach-children';
let result: ScenarioResult = 'failed';
try {
  const server = await service(box);
  assert.deepEqual(httpValue(await http(box, server.origin, '/healthz'), 200, Health), { ok: true });
  const invite = `inv_${'A'.repeat(22)}`;
  trace.redactSecret(invite);
  trace.redactSecret(CANNED_REGISTERED.token);
  const recorded = await http(box, server.origin, '/v1/reporters', { method: 'POST', json: { invite_code: invite } });
  assert.equal(recorded.status, 201);
  assert.equal(JSON.parse(recorded.body).token, CANNED_REGISTERED.token);
  const persona = configured(box, server.origin.origin);
  const a = cliValue(await cli(box, ['status'], { persona }));
  const b = cliValue(await cli(box, ['status'], { persona }));
  assert.notDeepEqual(a, b, 'Each child must get a separate home directory');
  assert.equal(statSync(join(persona.home!, '.config', 'wom', 'config.json')).mode & 0o777, 0o600);
  assert.equal(statSync(join(persona.home!, '.config', 'wom')).mode & 0o777, 0o700);
  const attempts = join(box.path, 'network-attempts');
  writeFileSync(attempts, '');
  cliValue(await cli(box, ['status'], { preload, env: { E2E_NETWORK_LOG: attempts } }));
  assert.equal(readFileSync(attempts, 'utf8'), '');
  cliValue(await cli(box, ['status'], { preload, env: { E2E_NETWORK_LOG: attempts, E2E_PROBE_PORT: String(server.port) } }));
  assert.equal(readFileSync(attempts, 'utf8'), 'socket\ndns\ndns\nsocket\n');

  for (const client of [await stdio(box), await remote(box, server.origin), await remote(box, server.origin, { modern: true })]) {
    assertServerInfo(client);
    assertToolList(await client.listTools(undefined, REQUEST_OPTIONS));
    const lookup = await client.callTool({ name: 'lookup_model_or_harness', arguments: { query: 'one-1' } }, REQUEST_OPTIONS);
    assert.equal(toolOutput(lookup, LookupOutput).status, 'resolved');
    await client.close();
  }
  const db = new DatabaseSync(server.db, { readOnly: true });
  const savedDb = join(trace.dir, 'db', 'wom.sqlite');
  try {
    assert.equal(db.prepare('SELECT n FROM proof').get()?.n, 1);
    await backup(db, savedDb);
  } finally { db.close(); }
  copyFileSync(`${server.db}-wal`, join(trace.dir, 'db', 'harness.sqlite-wal'));
  assert.equal((await server.stop('SIGKILL')).signal, 'SIGKILL');
  walkTranscript(trace);
  for (const path of ['transcript.jsonl', 'transcript.md']) {
    const contents = readFileSync(join(trace.dir, path), 'utf8');
    assert(contents.includes('wom_***') && contents.includes('inv_***'));
    for (const value of [CANNED_REGISTERED.token, invite, box.path, ROOT]) assert(!contents.includes(value));
  }

  const target = await recordingStub(box, cannedReply);
  let current: HostileCase = 'a';
  const upstream = await recordingStub(box, (request) => hostileReply(current, target.origin)(request));
  const url = new URL(`/v1/reviews?model=${encodeURIComponent(MODEL)}&harness=${HARNESS}`, upstream.origin);
  let foreign: unknown;
  for (const variant of HOSTILE_CASES) {
    current = variant;
    const read = await fetch(url, { redirect: 'manual' });
    const json = await read.json();
    if (variant === 'd' || variant === 'e' || variant === 'm') {
      assert.equal(read.status, 200);
      const value = ReviewsOutput.parse(json);
      if (variant === 'd') assert.equal(value.reviews[0]?.subject.model_id, 'alpha/one-2');
      else if (variant === 'e') {
        assert.equal(value.reviews[0]?.reviewer.model_id, FOREIGN_MODEL);
        foreign = value;
      }
    } else if (variant === 'i') {
      assert.equal(read.status, 302);
      assert.equal(new URL(read.headers.get('location')!).origin, target.origin.origin);
    } else {
      assert.equal(read.status, 200);
      assert(!ReviewsOutput.safeParse(json).success);
    }
    if (GET_ONLY_CASES.includes(variant)) continue;
    const write = await fetch(new URL('/v1/reviews', upstream.origin), {
      method: 'POST', body: JSON.stringify(REVIEW), headers: { 'content-type': 'application/json' }, redirect: 'manual',
    });
    assert.equal(write.status, variant === 'i' ? 302 : 201);
    assert(!SubmitOutput.safeParse(await write.json()).success);
  }
  assert.equal(upstream.requests.length, HOSTILE_CASES.length * 2 - GET_ONLY_CASES.length);
  assert.equal(upstream.requests[1]?.method, 'POST');
  assert.deepEqual(JSON.parse(upstream.requests[1]!.body), REVIEW);
  assert.deepEqual(target.requests, []);

  const rejected = new Transcript(join(box.path, 'rejected'));
  rejected.record({ scenario: 'harness', surface: 'cli', request: { argv: ['reviews', '--model', MODEL] },
    response: { stdout: JSON.stringify(foreign), stderr: '', exit_code: 0, signal: null }, exit_code: 0, ms: 0 });
  assert.throws(() => walkTranscript(rejected), (error: unknown) => error instanceof Error &&
    error.cause instanceof Error && error.cause.message === 'Unapproved string leaf at reviews.0.reviewer.model_id');

  const guarded = new Transcript(join(box.path, 'canary'));
  const rpc = { jsonrpc: '2.0', id: SAFE_CANARY, error: { code: -32601, message: 'method_not_found' } };
  const exception: Step = {
    scenario: 'E10', surface: 'mcp_http', ms: 0, status: 200,
    request: { method: 'POST', path: '/mcp', headers: {}, body: JSON.stringify({ jsonrpc: '2.0', id: SAFE_CANARY, method: CANARY }) },
    response: { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(rpc) },
  };
  guarded.record(exception);
  assertCanaries(guarded, 'E10', [savedDb]);
  guarded.record({ ...exception, response: { ...exception.response, body: JSON.stringify({ ...rpc, extra: SAFE_CANARY }) } });
  assert.throws(() => assertCanaries(guarded, 'E10'), /Canary reached/);

  result = 'passed';
} finally {
  if (parentValue === undefined) delete process.env.E2E_PARENT_ONLY;
  else process.env.E2E_PARENT_ONLY = parentValue;
  try { await box.close(); } finally {
    trace.finish({ harness: result }, FIXTURE_SNAPSHOT.catalog_version);
  }
}
assert(!existsSync(box.path));
console.log('Harness self-test passed: services, SQLite/WAL, CLI, stdio, both HTTP MCP eras, stubs, offline guard, redaction, and leaf walk');
console.log(`Artifact: e2e/artifacts/${basename(trace.dir)}/`);

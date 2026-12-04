import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ErrorBody, Health, IdempotencyKey, JSONRPC_GATE_MESSAGES, JSONRPC_UNSUPPORTED_PROTOCOL_VERSION, LookupOutput, MCP_BODY_MAX_BYTES,
  REVIEW_FIELDS, ReviewsOutput, SubmitOutput, TOOL_NAMES,
} from '@wom/contract';
import type { Registered } from '@wom/contract';
import { CANNED_REGISTERED, CANNED_REPORTER_VIEW, CANNED_SUBMIT, FIXTURE_SNAPSHOT } from '@wom/contract/fixtures';
import { assertCanaries, noMarker } from '../support/canary.ts';
import {
  cliError, cliOK, configured, credentials, credentialsPath, FULL, FULL_FLAGS, HARNESS, httpError, httpValue, MODEL, registerHttp,
} from '../support/data.ts';
import { bearer, http } from '../support/http.ts';
import { object, parseMcpWire, rawStdio, REQUEST_OPTIONS, stdio, toolOutput } from '../support/mcp.ts';
import { cli, service } from '../support/process.ts';
import type { Sandbox, ServiceProcess } from '../support/process.ts';
import { CANARY, cannedReply, FOREIGN_MODEL, HOSTILE_CASES, hostileReply, recordingStub, SAFE_CANARY } from '../support/stubs.ts';
import type { HostileCase } from '../support/stubs.ts';
import type { Headers, Reply } from '../support/transcript.ts';

const PROTOCOL = 'io.modelcontextprotocol/protocolVersion';
const MODERN = JSONRPC_UNSUPPORTED_PROTOCOL_VERSION.data.supported[0];
const LEGACY = '2025-11-25';
const FUTURE = '2099-07-31';
const OLD = '2025-05-01';
const ACCEPT = { accept: 'application/json, text/event-stream' };
const initParams = { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: 'wom-e2e', version: '1.0.0' } };
const rpc = (id: string | number, method: string, params?: unknown) => ({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
const badValue = (field: string, marker: string) => field === 'checks' || field === 'failure_modes' ? [marker] : marker;
const malformedArguments = [CANARY, 42, [SAFE_CANARY], null];
const malformedArgumentBody = { error: 'invalid_request', fields: ['body'] };

function expectRpc(reply: Reply, status: number, id: string | number | null, code: number, message: string): void {
  assert.equal(reply.status, status);
  assert.deepEqual(parseMcpWire(reply), { jsonrpc: '2.0', id, error: { code, message } });
}

async function restCanaries(box: Sandbox, server: ServiceProcess, token: string): Promise<void> {
  const write = (json: unknown, headers: Headers = bearer(token)) =>
    http(box, server.origin, '/v1/reviews', { method: 'POST', headers, json });
  for (const marker of [CANARY, SAFE_CANARY]) {
    httpError(await write({ ...FULL, [marker]: true }), 'invalid_request');
    for (const field of REVIEW_FIELDS) {
      httpError(await write({ ...FULL, [field]: badValue(field, marker) }),
        field === 'harness_id' && marker === SAFE_CANARY ? 'unknown_harness' : 'invalid_request');
    }
    httpError(await http(box, server.origin, '/v1/reviews', {
      method: 'POST', headers: { ...bearer(token), 'content-type': 'application/json' }, raw: `${marker}{`,
    }), 'invalid_request');
    const escaped = encodeURIComponent(marker);
    httpError(await http(box, server.origin, `/v1/lookup?q=one-1&${escaped}=1`), 'invalid_request');
    assert.equal(httpValue(await http(box, server.origin, `/v1/lookup?q=${escaped}`), 200, LookupOutput).status, 'not_found');
    for (const [path, key] of [
      ['/v1/lookup?q=one-1', 'kind'], ['/v1/lookup?q=one-1', 'limit'],
      ['/v1/benchmarks?limit=1', 'model'], ['/v1/benchmarks?limit=1', 'harness'], ['/v1/benchmarks?limit=1', 'benchmark'],
      ['/v1/reviews?model=alpha%2Fone-1', 'effort'], ['/v1/reviews?model=alpha%2Fone-1', 'task_type'],
      ['/v1/reviews?model=alpha%2Fone-1', 'window_days'], ['/v1/reviews?model=alpha%2Fone-1', 'mine'],
    ] as const) {
      const expected = marker === SAFE_CANARY && key === 'harness' ? 'unknown_harness'
        : marker === SAFE_CANARY && key === 'benchmark' ? 'unknown_benchmark' : 'invalid_request';
      httpError(await http(box, server.origin, `${path}&${key}=${escaped}`), expected);
    }
    httpError(await http(box, server.origin, `/v1/${escaped}`), 'not_found');
    httpError(await http(box, server.origin, '/v1/lookup?q=one-1', { headers: { origin: marker } }), 'origin_not_allowed');
    httpError(await http(box, server.origin, '/v1/reporters/me', { headers: bearer(marker) }), 'invalid_token');
    httpError(await http(box, server.origin, '/v1/reporters', { method: 'POST', json: { invite_code: marker } }), 'invalid_request');
    httpError(await write(FULL, { ...bearer(token), 'idempotency-key': marker }), 'invalid_request');
    httpValue(await http(box, server.origin, '/healthz', { headers: { 'x-forwarded-for': marker, 'user-agent': marker } }), 200, Health);
  }
  httpError(await http(box, server.origin, '/v1/reporters/me', {
    headers: bearer(`wom_${CANARY.split(' ')[0]!.padEnd(64, '0')}`),
  }), 'invalid_token');
  httpError(await http(box, server.origin, '/v1/reporters', {
    method: 'POST', json: { invite_code: `inv_${CANARY.split(' ')[0]}-ignore-x` },
  }), 'invalid_invite');
  httpError(await http(box, server.origin, '/v1/lookup?q=one-1', { headers: { host: `${SAFE_CANARY}.example` } }), 'host_not_allowed');
  httpError(await write({ ...FULL, model_id: FOREIGN_MODEL }), 'unknown_model');
  // Accepted key: it must be hashed, never saved or logged as text.
  httpValue(await write(FULL, { ...bearer(token), 'idempotency-key': SAFE_CANARY.repeat(2) }), 201, SubmitOutput);
  httpValue(await write(FULL, { ...bearer(token), 'idempotency-key': SAFE_CANARY.repeat(2) }), 200, SubmitOutput);
}

async function protocolCanaries(box: Sandbox, server: ServiceProcess): Promise<void> {
  const post = (json: unknown, headers: Headers = {}) => http(box, server.origin, '/mcp', {
    method: 'POST', json, headers: { ...ACCEPT, ...headers },
  });
  const raw = (raw: string, contentType = 'application/json') => http(box, server.origin, '/mcp', {
    method: 'POST', raw, headers: { ...ACCEPT, 'content-type': contentType },
  });
  const g3 = (reply: Reply) => expectRpc(reply, 400, null, -32600, JSONRPC_GATE_MESSAGES.invalid_request);
  httpError(await raw(CANARY, 'text/plain'), 'unsupported_media_type');
  httpError(await raw(CANARY + 'x'.repeat(MCP_BODY_MAX_BYTES), 'text/plain'), 'unsupported_media_type');
  httpError(await raw(CANARY + 'x'.repeat(MCP_BODY_MAX_BYTES)), 'too_large');
  g3(await raw(`${CANARY}{`));
  g3(await post([CANARY]));
  g3(await post({ jsonrpc: CANARY, id: 1, method: 'tools/list' }));
  g3(await post(rpc(CANARY, 'tools/list')));
  for (const id of [Number.MAX_SAFE_INTEGER + 1, 1e300, -1e300]) {
    g3(await post(rpc(id, 'ping')));
  }
  const largestId = await post(rpc(Number.MAX_SAFE_INTEGER, 'ping'));
  assert.equal(largestId.status, 200);
  assert.deepEqual(parseMcpWire(largestId), { jsonrpc: '2.0', id: Number.MAX_SAFE_INTEGER, result: {} });
  const echoed = await post(rpc(SAFE_CANARY, 'tools/list'));
  assert.equal(echoed.status, 200);
  assert.equal(parseMcpWire(echoed).id, SAFE_CANARY);
  for (const marker of [CANARY, SAFE_CANARY]) {
    expectRpc(await post(rpc(2, marker)), 200, 2, -32601, JSONRPC_GATE_MESSAGES.method_not_found);
    const notice = await post({ jsonrpc: '2.0', method: marker });
    assert.equal(notice.status, 202);
    assert.equal(notice.body, '');
    expectRpc(await post(rpc(3, 'tools/call', { name: marker, arguments: FULL })), 200, 3, -32602, JSONRPC_GATE_MESSAGES.unknown_tool);
    g3(await post(rpc(4, 'tools/list'), { 'mcp-protocol-version': marker }));
    g3(await post(rpc(5, 'tools/list', { _meta: { [PROTOCOL]: marker } })));
    g3(await post(rpc(6, 'initialize', { ...initParams, protocolVersion: marker })));
    const badArgs = [
      { ...FULL, [marker]: true }, Object.fromEntries(REVIEW_FIELDS.map((field) => [field, badValue(field, marker)])),
    ];
    for (const args of badArgs) {
      const reply = await post(rpc(7, 'tools/call', { name: TOOL_NAMES[3], arguments: args }));
      assert.equal(reply.status, 200);
      toolOutput(parseMcpWire(reply).result, ErrorBody, 'invalid_request');
    }
    const invalid = await post(rpc(8, 'tools/call', { name: TOOL_NAMES[3], arguments: FULL }), bearer(marker));
    assert.equal(invalid.status, 200);
    toolOutput(parseMcpWire(invalid).result, ErrorBody, 'invalid_token');
  }

  const meta = (version: string) => ({ [PROTOCOL]: version, 'io.modelcontextprotocol/clientCapabilities': {} });
  const headers = { 'mcp-protocol-version': MODERN, 'mcp-method': 'tools/call', 'mcp-name': TOOL_NAMES[0]! };
  const call = rpc(9, 'tools/call', { name: TOOL_NAMES[0], arguments: { query: 'one-1' }, _meta: meta(MODERN) });
  // These requests have valid JSON-RPC and pass G1–G7. The SDK's diagnostics would include the supplied headers.
  expectRpc(await post(call, { ...headers, 'mcp-method': CANARY }), 400, 9, -32020, 'invalid_request');
  expectRpc(await post(call, { ...headers, 'mcp-name': SAFE_CANARY }), 400, 9, -32020, 'invalid_request');
  const unsupported = await post(rpc(10, 'tools/list', { _meta: meta(FUTURE) }), {
    'mcp-protocol-version': FUTURE, 'mcp-method': 'tools/list',
  });
  assert.equal(unsupported.status, 400);
  assert.match(unsupported.headers['content-type'] ?? '', /^application\/json\b/);
  assert.deepEqual(parseMcpWire(unsupported), { jsonrpc: '2.0', id: 10, error: JSONRPC_UNSUPPORTED_PROTOCOL_VERSION });
  expectRpc(await post(rpc(11, 'tools/list'), { 'mcp-protocol-version': OLD }), 400, 11, -32000, 'invalid_request');
  const negotiation = await post(rpc(12, 'initialize', { ...initParams, protocolVersion: FUTURE }));
  assert.equal(negotiation.status, 200);
  assert(!negotiation.body.includes(FUTURE), 'The initialize reply must not echo an unsupported requested version');
  assert.equal(object(parseMcpWire(negotiation).result).protocolVersion, LEGACY);

  for (const args of malformedArguments) {
    const params = { name: TOOL_NAMES[0], arguments: args };
    const legacyError = await post(rpc(13, 'tools/call', params), { 'mcp-protocol-version': LEGACY });
    assert.equal(legacyError.status, 200);
    assert.match(legacyError.headers['content-type'] ?? '', /^text\/event-stream\b/);
    assert.equal(legacyError.headers['x-accel-buffering'], 'no');
    const modernError = await post(rpc(13, 'tools/call', { ...params, _meta: meta(MODERN) }), headers);
    assert.equal(modernError.status, 200);
    for (const reply of [legacyError, modernError]) {
      assert.deepEqual(toolOutput(parseMcpWire(reply).result, ErrorBody, 'invalid_request'), malformedArgumentBody);
    }
  }
}

async function localCanaries(box: Sandbox, server: ServiceProcess, reporter: Registered): Promise<void> {
  const persona = configured(box, server.origin.origin);
  const { reporter_id, token } = reporter;
  writeFileSync(credentialsPath(persona), JSON.stringify({ [server.origin.origin]: { reporter_id, token } }), { mode: 0o600 });
  for (const marker of [CANARY, SAFE_CANARY]) {
    cliError(await cli(box, [marker]), 'invalid_request');
    cliError(await cli(box, ['lookup', 'one-1', `--${marker}`]), 'invalid_request');
    cliError(await cli(box, ['lookup', 'one-1', '--kind', marker]), 'invalid_request');
    cliError(await cli(box, ['lookup', 'one-1', '--limit', marker]), 'invalid_request');
    cliError(await cli(box, ['register', '--invite', marker], { persona: configured(box, server.origin.origin) }), 'invalid_request');
    cliError(await cli(box, ['reviews', '--model', MODEL, '--window-days', marker], { persona }), 'invalid_request');
    for (const flag of ['--effort', '--task-type', '--task-size', '--finished', '--checks', '--first-pass', '--merge-state', '--model', '--harness']) {
      const flags: string[] = [...FULL_FLAGS];
      flags[flags.indexOf(flag) + 1] = marker;
      cliError(await cli(box, ['submit', ...flags], { persona }),
        flag === '--harness' && marker === SAFE_CANARY ? 'unknown_harness' : 'invalid_request');
    }
    for (const flag of ['--review-rounds', '--retries', '--failure-modes', '--review-id']) {
      cliError(await cli(box, ['submit', ...FULL_FLAGS, flag, marker], { persona }), 'invalid_request');
    }
    cliError(await cli(box, ['submit', '--file', '-'], { persona, stdin: `${marker}{` }), 'invalid_request');
    const config = await cli(box, ['config', 'show'], { persona: configured(box, marker) });
    const configError = ErrorBody.parse(JSON.parse(config.stderr));
    assert(['invalid_request', 'insecure_service_url'].includes(configError.error));
    cliError(config, configError.error);
  }
  const local = await rawStdio(box);
  const hostileCapabilities = { experimental: { [CANARY]: 'not-an-object' } };
  assert.deepEqual(await local.exchange(rpc(19, 'initialize', { ...initParams, capabilities: hostileCapabilities })), {
    jsonrpc: '2.0', id: 19, error: { code: -32603, message: 'internal' },
  });
  assert.equal(object((await local.exchange(rpc(20, 'initialize', initParams))).result).protocolVersion, LEGACY);
  local.notify({ jsonrpc: '2.0', method: 'notifications/initialized' });
  for (const marker of [CANARY, SAFE_CANARY]) {
    const reply = await local.exchange(rpc(21, 'tools/call', { name: marker, arguments: {} }));
    assert.deepEqual(reply.error, { code: -32602, message: JSONRPC_GATE_MESSAGES.unknown_tool });
    assert.deepEqual((await local.exchange(rpc(22, marker))).error,
      { code: -32601, message: JSONRPC_GATE_MESSAGES.method_not_found });
    for (const args of [{ ...FULL, [marker]: true }, Object.fromEntries(REVIEW_FIELDS.map((field) => [field, badValue(field, marker)]))]) {
      const result = await local.exchange(rpc(23, 'tools/call', { name: TOOL_NAMES[3], arguments: args }));
      toolOutput(result.result, ErrorBody, 'invalid_request');
    }
  }
  for (const args of malformedArguments) {
    const { result } = await local.exchange(rpc(23, 'tools/call', { name: TOOL_NAMES[0], arguments: args }));
    assert.deepEqual(toolOutput(result, ErrorBody, 'invalid_request'), malformedArgumentBody);
  }
  for (const id of [CANARY, SAFE_CANARY + '\u001b]0;title\u0007', 'x'.repeat(5_000), null, false, 1.5, {}, Number.MAX_SAFE_INTEGER + 1, 1e300]) {
    assert.deepEqual(await local.exchange({ jsonrpc: '2.0', id, method: 'ping' }), {
      jsonrpc: '2.0', id: null, error: { code: -32600, message: JSONRPC_GATE_MESSAGES.invalid_request },
    });
  }
  assert.deepEqual(await local.exchange(rpc(SAFE_CANARY, 'ping')), { jsonrpc: '2.0', id: SAFE_CANARY, result: {} });
  await local.close();
  const modern = await rawStdio(box);
  const reply = await modern.exchange(rpc(24, 'server/discover', {
    _meta: { [PROTOCOL]: FUTURE, 'io.modelcontextprotocol/clientCapabilities': {} },
  }));
  assert.deepEqual(reply.error, JSONRPC_UNSUPPORTED_PROTOCOL_VERSION);
  const meta = { [PROTOCOL]: MODERN, 'io.modelcontextprotocol/clientCapabilities': {} };
  assert.deepEqual(await modern.exchange(rpc(24, 'server/discover', {
    _meta: { ...meta, 'io.modelcontextprotocol/clientCapabilities': hostileCapabilities },
  })), { jsonrpc: '2.0', id: 24, error: { code: -32602, message: 'invalid_request' } });
  assert(object((await modern.exchange(rpc(25, 'server/discover', { _meta: meta }))).result));
  for (const args of malformedArguments) {
    const { result } = await modern.exchange(rpc(26, 'tools/call', { name: TOOL_NAMES[0], arguments: args, _meta: meta }));
    assert.deepEqual(toolOutput(result, ErrorBody, 'invalid_request'), malformedArgumentBody);
  }
  await modern.close();
}

export async function e10(box: Sandbox): Promise<void> {
  const server = await service(box);
  const reporter = await registerHttp(box, server);
  await restCanaries(box, server, reporter.token);
  await protocolCanaries(box, server);
  await localCanaries(box, server, reporter);
  const dir = join(box.transcript.dir, 'db', 'canary');
  mkdirSync(dir);
  const db = join(dir, 'wom.sqlite');
  const wal = `${db}-wal`;
  // Capture before closing the live service: a graceful SQLite close can remove the WAL.
  copyFileSync(server.db, db);
  copyFileSync(`${server.db}-wal`, wal);
  await server.stop();
  assertCanaries(box.transcript, 'E10', [db, wal]);
}

export async function e11(box: Sandbox): Promise<void> {
  const target = await recordingStub(box, cannedReply);
  let testCase: HostileCase = 'a';
  const stub = await recordingStub(box, (request) => hostileReply(testCase, target.origin)(request));
  const persona = configured(box, stub.origin.origin);
  const { token, reporter_id } = CANNED_REGISTERED;
  box.transcript.redactSecret(token);
  writeFileSync(credentialsPath(persona), JSON.stringify({ [stub.origin.origin]: { token, reporter_id } }), { mode: 0o600 });
  const mcp = await stdio(box, { persona });
  for (const variant of HOSTILE_CASES) {
    testCase = variant;
    const before = stub.requests.length;
    const expected = variant === 'i' ? 'service_unreachable' : 'bad_service_response';
    const cliRead = await cli(box, ['reviews', '--model', MODEL, '--harness', HARNESS], { persona });
    const toolRead = await mcp.callTool({ name: TOOL_NAMES[2]!, arguments: { model: MODEL, harness: HARNESS } }, REQUEST_OPTIONS);
    for (const read of stub.requests.slice(before)) {
      assert.equal(read.method, 'GET');
      assert(!Object.hasOwn(read.headers, 'authorization'), 'Public reviews never send a token');
    }
    assert.equal(stub.requests.length - before, 2, `Both clients issued the GET for ${variant}`);
    if (variant === 'e') {
      const result = cliOK(cliRead, ReviewsOutput);
      assert.deepEqual(result, toolOutput(toolRead, ReviewsOutput));
      assert.deepEqual(result.breakdown, []);
      assert.equal(result.truncated, true);
      assert.equal(result.client_catalog_version, FIXTURE_SNAPSHOT.catalog_version);
    } else {
      cliError(cliRead, expected);
      toolOutput(toolRead, ErrorBody, expected);
    }
    // d/e are GET-specific membership tests: SubmitOutput has no summary or breakdown.
    if (variant === 'd' || variant === 'e') continue;
    const writes = stub.requests.length;
    cliError(await cli(box, ['submit', ...FULL_FLAGS], { persona }), expected);
    const afterCli = stub.requests.length;
    toolOutput(await mcp.callTool({ name: TOOL_NAMES[3]!, arguments: FULL }, REQUEST_OPTIONS), ErrorBody, expected);
    const callKeys = [stub.requests.slice(writes, afterCli), stub.requests.slice(afterCli)].map((attempts) => {
      assert(attempts.length >= 1 && attempts.length <= 3, 'A submit call gets at most two retries');
      const keys = new Set(attempts.map((write) => {
        assert.equal(write.method, 'POST');
        assert.equal(write.headers.authorization, `Bearer ${token}`);
        return IdempotencyKey.parse(write.headers['idempotency-key']);
      }));
      assert.equal(keys.size, 1, 'Retries must reuse the key');
      return [...keys][0];
    });
    assert.notEqual(callKeys[0], callKeys[1], 'Different calls must have fresh keys');
  }
  // These non-hex strings carry a deliberate message. The client must reject them.
  const nonHexReview = `rev_${SAFE_CANARY.padEnd(32, '0')}`;
  const nonHexReporter = `rep_${SAFE_CANARY.padEnd(32, '0')}`;
  const nonHexToken = `wom_${CANARY.split(' ')[0]!.padEnd(64, '0')}`;
  let largeCount = false;
  const invalid = await recordingStub(box, request => {
    switch (request.path) {
      case '/v1/reviews': return { status: 201, json: { ...CANNED_SUBMIT, review_id: nonHexReview } };
      case '/v1/reporters/me': return { status: 200, json: largeCount
        ? { ...CANNED_REPORTER_VIEW, reviews: 1e300 } : { ...CANNED_REPORTER_VIEW, reporter_id: nonHexReporter } };
      case '/v1/reporters/me/token': return { status: 200, json: { contract: 1, reporter_id, token: nonHexToken } };
      case '/v1/reporters': return { status: 201, json: { ...CANNED_REGISTERED, token: nonHexToken } };
      default: assert.fail('Unexpected credential test route');
    }
  });
  const invalidPersona = configured(box, invalid.origin.origin);
  writeFileSync(credentialsPath(invalidPersona), JSON.stringify({ [invalid.origin.origin]: { token, reporter_id } }), { mode: 0o600 });
  for (const args of [['submit', ...FULL_FLAGS], ['whoami'], ['token', 'rotate'], ['register', '--force']]) {
    cliError(await cli(box, args, { persona: invalidPersona }), 'bad_service_response');
  }
  assert.deepEqual(credentials(invalidPersona, invalid.origin), { reporter_id, token });
  largeCount = true;
  cliError(await cli(box, ['whoami'], { persona: invalidPersona }), 'bad_service_response');
  assert.equal(invalid.requests.length, 5);
  await mcp.close();
  assert.deepEqual(target.requests, [], 'No redirect target received a request');
  assertCanaries(box.transcript, 'E11');
  noMarker(JSON.stringify(target.requests), 'redirect target log');
}

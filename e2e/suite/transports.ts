import assert from 'node:assert/strict';
import { createConnection } from 'node:net';
import type { Client } from '@modelcontextprotocol/client';
import {
  BenchmarksOutput, ErrorBody, Health, LookupOutput, ReviewsOutput, REVIEWS_RESPONSE_MAX_BYTES, SubmitOutput, TOOL_NAMES,
} from '@wom/contract';
import { FIXTURE_SNAPSHOT } from '@wom/contract/fixtures';
import {
  cliError, cliOK, REVIEW, HARNESS, httpError, httpValue, MODEL, postReview, readReviews, registerCli, registerHttp,
} from '../support/data.ts';
import { bearer, http } from '../support/http.ts';
import { assertServerInfo, assertToolList, object, parseMcpWire, remote, REQUEST_OPTIONS, stdio, toolOutput } from '../support/mcp.ts';
import { cli, service, serviceRequests, until } from '../support/process.ts';
import type { Sandbox } from '../support/process.ts';
import { cannedReply, recordingStub } from '../support/stubs.ts';

const lookupArgs = { query: 'one-1' };
const benchmarkArgs = { model: MODEL };
const reviewsArgs = { mine: true };
const call = (client: Client, index: number, args: Record<string, unknown>) =>
  client.callTool({ name: TOOL_NAMES[index]!, arguments: args }, REQUEST_OPTIONS);

function assertBudget(result: unknown): void {
  const content = object((object(result).content as unknown[])[0]);
  assert(typeof content.text === 'string' && Buffer.byteLength(content.text) <= REVIEWS_RESPONSE_MAX_BYTES);
}

export async function e7(box: Sandbox): Promise<void> {
  const server = await service(box);
  const reporter = await registerHttp(box, server);
  for (const modern of [false, true]) {
    const unauthenticated = await remote(box, server.origin, { modern });
    assertServerInfo(unauthenticated);
    assertToolList(await unauthenticated.listTools(undefined, REQUEST_OPTIONS));
    assert.equal(toolOutput(await call(unauthenticated, 0, lookupArgs), LookupOutput).status, 'resolved');
    assert.equal(toolOutput(await call(unauthenticated, 1, benchmarkArgs), BenchmarksOutput).results.length, 2);
    const aggregate = await call(unauthenticated, 2, { model: MODEL });
    assertBudget(aggregate);
    assert.equal(toolOutput(aggregate, ReviewsOutput).scope, 'all');
    const before = box.transcript.readSteps().length;
    toolOutput(await call(unauthenticated, 3, REVIEW), ErrorBody, 'auth_required');
    const wire = box.transcript.readSteps().slice(before).filter((step) => step.surface === 'mcp_http');
    assert(wire.some((step) => step.status === 200 && JSON.parse(step.request.body).method === 'tools/call'));
    toolOutput(await call(unauthenticated, 2, reviewsArgs), ErrorBody, 'auth_required');
    await unauthenticated.close();

    const invalid = await remote(box, server.origin, { modern, token: 'not-a-reporter-token' });
    assertToolList(await invalid.listTools(undefined, REQUEST_OPTIONS));
    assert.equal(toolOutput(await call(invalid, 2, { model: MODEL }), ReviewsOutput).scope, 'all');
    toolOutput(await call(invalid, 3, REVIEW), ErrorBody, 'invalid_token');
    toolOutput(await call(invalid, 2, reviewsArgs), ErrorBody, 'invalid_token');
    await invalid.close();

    const authenticated = await remote(box, server.origin, { modern, token: reporter.token });
    assertToolList(await authenticated.listTools(undefined, REQUEST_OPTIONS));
    const beforePublic = serviceRequests(server.child).length;
    assert.equal(toolOutput(await call(authenticated, 2, { model: MODEL }), ReviewsOutput).scope, 'all');
    const publicLog = await until(() => serviceRequests(server.child)[beforePublic], 'Missing public MCP request log');
    assert.equal(object(publicLog).reporter_id, null);
    const saved = toolOutput(await call(authenticated, 3, REVIEW), SubmitOutput);
    assert.deepEqual([saved.revision, saved.reporter_kind, saved.client_catalog_version], [1, 'self_registered', null]);
    const count = modern ? 2 : 1;
    assert.equal(toolOutput(await call(authenticated, 2, reviewsArgs), ReviewsOutput).summary.reviews, count);
    assert.equal((await readReviews(box, server, '/v1/reviews?mine=true', reporter.token)).summary.reviews, count);
    await authenticated.close();
  }
}

export async function e8(box: Sandbox): Promise<void> {
  const server = await service(box);
  const other = await recordingStub(box, cannedReply);
  const { persona, registered } = await registerCli(box, server);
  const client = await stdio(box, { persona, env: { WOM_URL: other.origin.origin } });
  assertServerInfo(client);
  assertToolList(await client.listTools(undefined, REQUEST_OPTIONS));
  assert.equal(toolOutput(await call(client, 0, lookupArgs), LookupOutput).status, 'resolved');
  assert.equal(toolOutput(await call(client, 1, benchmarkArgs), BenchmarksOutput).results.length, 2);
  const saved = toolOutput(await call(client, 3, REVIEW), SubmitOutput);
  assert.equal(saved.client_catalog_version, FIXTURE_SNAPSHOT.catalog_version);
  const own = await call(client, 2, reviewsArgs);
  assertBudget(own);
  const output = toolOutput(own, ReviewsOutput);
  assert.equal(output.client_catalog_version, FIXTURE_SNAPSHOT.catalog_version);
  assert.equal(output.summary.reviews, 1);
  assert.equal((await readReviews(box, server, '/v1/reviews?mine=true', registered.token)).summary.reviews, 1);
  await client.close();
  assert.deepEqual(other.requests, [], 'The stdio child must ignore WOM_URL');
}

export async function e9(box: Sandbox): Promise<void> {
  const server = await service(box);
  const beforeFraming = serviceRequests(server.child).length;
  const raw = (request: string) => new Promise<string>((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: Number(server.origin.port) });
    let bytes = '';
    socket.setTimeout(12_000, () => socket.destroy(new Error('HTTP framing probe timed out')));
    socket.setEncoding('ascii');
    socket.on('data', part => { bytes += part; });
    socket.once('end', () => resolve(bytes));
    socket.once('error', reject);
    socket.once('connect', () => socket.write(request));
  });
  const body = '{"error":"invalid_request"}';
  const expected = [
    'HTTP/1.1 400 Bad Request', 'Content-Type: application/json; charset=utf-8',
    'X-Content-Type-Options: nosniff', 'Wom-Contract: 2', 'Cache-Control: no-store',
    'Connection: close', `Content-Length: ${Buffer.byteLength(body)}`, '', body,
  ].join('\r\n');
  const probes = [
    'GET /v1/status HTTP/1.1\r\nConnection: close\r\n\r\n',
    'GET /v1\\synthetic-marker HTTP/1.1\r\nHost: localhost\r\nExpect: 100-continue\r\n\r\n',
    'OPTIONS * HTTP/1.1\r\nHost: localhost\r\n\r\n',
    'GET http://synthetic.example/status HTTP/1.1\r\nHost: localhost\r\n\r\n',
    'GET /healthz HTTP/1.1\r\nHost: localhost\r\nExpect: synthetic-marker\r\n\r\n',
    'SYNTHETIC /healthz HTTP/1.1\r\nHost: localhost\r\n\r\n',
    `GET /healthz HTTP/1.1\r\nHost: localhost\r\nX-Long: ${'a'.repeat(20_000)}\r\n\r\n`,
    'GET /healthz HTTP/1.1\r\nHo',
  ];
  for (const request of probes) assert.equal(await raw(request), expected);
  await until(() => serviceRequests(server.child).length === beforeFraming + probes.length ? true : undefined,
    'All rejected frames must have one fixed log line');
  assert.deepEqual(serviceRequests(server.child).slice(beforeFraming), probes.map(() => ({ event: 'http_framing_rejected' })));
  const continued = await raw('GET /healthz HTTP/1.1\r\nHost: localhost\r\nExpect: 100-continue\r\nConnection: close\r\n\r\n');
  assert(continued.startsWith('HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\n'));
  assert(continued.endsWith('{"ok":true}'));
  const largeChunk = 'a'.repeat(17 * 1024);
  const chunked = await raw('POST /v1/reviews HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n' +
    `Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n${largeChunk.length.toString(16)}\r\n${largeChunk}\r\n0\r\n\r\n`);
  assert(chunked.startsWith('HTTP/1.1 413 Payload Too Large\r\n'));
  assert(chunked.includes('{"error":"too_large"}'));
  const origin = 'https://evil.example';
  const spoof = 'foreign.example';
  httpError(await http(box, server.origin, '/mcp', { method: 'POST', headers: { origin }, json: {
    jsonrpc: '2.0', id: 1, method: 'tools/list',
  } }), 'origin_not_allowed');
  httpError(await http(box, server.origin, '/v1/lookup?q=one-1', { headers: { origin } }), 'origin_not_allowed');
  httpError(await http(box, server.origin, '/v1/status', { headers: { host: spoof } }), 'host_not_allowed');
  httpValue(await http(box, server.origin, '/healthz', { headers: { host: spoof } }), 200, Health);
  httpError(await http(box, server.origin, '/mcp'), 'method_not_allowed');
  httpError(await http(box, server.origin, '/mcp', { method: 'DELETE' }), 'method_not_allowed');
  httpError(await http(box, server.origin, '/v1/reviews', { method: 'POST', json: 'a'.repeat(17 * 1024) }), 'too_large');
  const { registered, persona } = await registerCli(box, server);
  httpValue(await http(box, server.origin, '/v1/reviews', {
    method: 'POST', headers: { ...bearer(registered.token), 'content-type': 'application/json' },
    raw: `{"overall":"synthetic-invalid",${JSON.stringify(REVIEW).slice(1)}`,
  }), 201, SubmitOutput);
  for (let index = 1; index < 30; index++) await postReview(box, server, registered.token, REVIEW);
  const limited = await http(box, server.origin, '/v1/reviews', { method: 'POST', headers: bearer(registered.token), json: REVIEW });
  httpError(limited, 'rate_limited');
  for (let index = 0; index < 4; index++) await registerHttp(box, server);
  httpError(await http(box, server.origin, '/v1/reporters', { method: 'POST', json: {} }), 'rate_limited');

  const recorder = await recordingStub(box, cannedReply);
  cliOK(await cli(box, ['--url', recorder.origin.origin, 'reviews', '--model', MODEL, '--harness', HARNESS], { persona }), ReviewsOutput);
  assert.equal(recorder.requests.length, 1);
  assert(!Object.hasOwn(recorder.requests[0]!.headers, 'authorization'));
  cliError(await cli(box, ['--url', recorder.origin.origin, 'reviews', '--mine'], { persona }), 'auth_required');
  assert.equal(recorder.requests.length, 1, 'Missing credentials for the override origin must not make an authenticated request');
  const redirector = await recordingStub(box, () => ({ status: 302, headers: { location: recorder.origin.href }, json: {} }));
  cliError(await cli(box, ['--url', redirector.origin.origin, 'reviews', '--model', MODEL], { persona }), 'service_unreachable');
  assert.equal(recorder.requests.length, 1, 'Redirect target must not be reached');
  httpError(await http(box, server.origin, '/v1/lookup?q=one-1', { headers: { 'wom-contract': '1' } }), 'unsupported_contract');
  httpError(await http(box, server.origin, '/v1/lookup?q=one-1&extra=value'), 'invalid_request');
  httpError(await http(box, server.origin, '/v1/lookup?q=one-1&q=one-2'), 'invalid_request');
  for (let index = 0; index < 20; index++) {
    httpError(await http(box, server.origin, '/v1/reporters/me', { headers: bearer('synthetic-invalid') }), 'invalid_token');
  }
  const ping = { jsonrpc: '2.0', id: 42, method: 'ping' };
  const accept = { accept: 'application/json, text/event-stream' };
  httpError(await http(box, server.origin, '/mcp', { method: 'POST', headers: { ...accept, ...bearer(registered.token) }, json: ping }), 'rate_limited');
  const publicPing = await http(box, server.origin, '/mcp', { method: 'POST', headers: accept, json: ping });
  assert.equal(publicPing.status, 200);
  assert.deepEqual(parseMcpWire(publicPing), { jsonrpc: '2.0', id: 42, result: {} });
}

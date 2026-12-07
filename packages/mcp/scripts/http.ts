import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import {
  CLIENT_CAPABILITIES_META_KEY, PROTOCOL_VERSION_META_KEY, SERVER_INFO_META_KEY, SUPPORTED_PROTOCOL_VERSIONS,
} from '@modelcontextprotocol/server';
import {
  HTTP_TIMEOUT_MS, JSONRPC_GATE_MESSAGES as MESSAGES, JSONRPC_UNSUPPORTED_PROTOCOL_VERSION, MCP_BODY_MAX_BYTES,
  SERVER_INSTRUCTIONS, SERVICE_NAME, WomError,
} from '@wom/contract';
import type { McpFetch } from '@wom/contract';
import { createMcpFetch } from '../src/index.ts';
import { CANARY, fixtureBackend, LOOKUP, REVIEW, SAFE_CANARY, SUBMIT, VERSION } from './fixture.ts';
import type { RecordStep } from './fixture.ts';

export const MODERN = JSONRPC_UNSUPPORTED_PROTOCOL_VERSION.data.supported[0];
const UNSUPPORTED = '2099-12-31';
const UNSUPPORTED_LEGACY = '2025-01-02';
const PREFERRED_LEGACY = SUPPORTED_PROTOCOL_VERSIONS[0];
const ACCEPT = 'application/json, text/event-stream';

type RequestContext = ReturnType<Parameters<McpFetch>[1]>;
function fixtureContext(value: string | string[] | undefined): RequestContext {
  if (value === 'invalid' || value === 'revoked') return { caller: null, auth: value };
  if (value === 'self_registered' || value === 'invited') {
    return {
      auth: 'valid',
      caller: {
        reporter_id: `rep_${(value === 'self_registered' ? 'a' : 'b').repeat(32)}`,
        identity: value === 'self_registered' ? 'anonymous' : 'invite',
        reporter_kind: value,
        group: null,
      },
    };
  }
  return { caller: null, auth: 'none' };
}

export async function listenForSmoke() {
  const mcp = createMcpFetch({
    version: VERSION,
    backendFor({ auth, caller }) {
      if (auth === 'revoked') throw new Error(CANARY); // Exercise SDK factory-error handling, not a tool error.
      const backend = fixtureBackend();
      return {
        ...backend,
        async submitReview(input) {
          if (auth === 'invalid') throw new WomError('invalid_token');
          const output = await backend.submitReview(input);
          return caller === null ? output : { ...output, reporter_kind: caller.reporter_kind };
        },
      };
    },
  });
  const origin = new URL('http://127.0.0.1/mcp');
  const server = createServer(async (req, res) => {
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    try {
      const headers = new Headers();
      for (const [key, values] of Object.entries(req.headersDistinct)) {
        for (const value of values ?? []) headers.append(key, value);
      }
      const init: RequestInit & { duplex?: 'half' } = { method: req.method, headers, signal: abort.signal };
      if (req.method === 'POST') {
        // Node's stream/web declarations differ from the Fetch declarations.
        init.body = Readable.toWeb(req) as unknown as ReadableStream<Uint8Array>;
        init.duplex = 'half';
      }
      const response = await mcp(new Request(origin, init), () => fixtureContext(req.headers['x-smoke-context']));
      req.resume(); // Drain a body the ingress gate stopped reading.
      res.sendDate = false;
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  origin.port = String(address.port);
  return {
    origin,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}

const rpc = (method: unknown, params?: unknown, id: unknown = 7) => ({ jsonrpc: '2.0', id, method, params });
const error = (code: number, message: string, id: unknown = 7) => ({ jsonrpc: '2.0', id, error: { code, message } });
const result = (output: unknown, id: unknown = 7) => ({ jsonrpc: '2.0', id, result: output });
const invalid = error(-32600, MESSAGES.invalid_request, null);
const mismatch = error(-32020, MESSAGES.invalid_request);
const modern = (method: string, params: object = {}, version: string = MODERN) => rpc(method, {
  ...params, _meta: { [PROTOCOL_VERSION_META_KEY]: version, [CLIENT_CAPABILITIES_META_KEY]: {} },
});
const modernHeaders = (method: string, name?: string, version: string = MODERN) => ({
  'Mcp-Method': method, 'Mcp-Protocol-Version': version, ...(name === undefined ? {} : { 'Mcp-Name': name }),
});

type Case = {
  name: string;
  body: unknown;
  status: number;
  expected: unknown;
  encoding?: 'sse' | 'empty';
  headers?: Record<string, string>;
  raw?: boolean;
  chunked?: boolean;
  allowSafeId?: boolean;
};

async function exchange(origin: URL, record: RecordStep, test: Case) {
  const text = test.raw ? String(test.body) : JSON.stringify(test.body);
  const bytes = Buffer.from(text);
  const headers = { 'Content-Type': 'application/json', Accept: ACCEPT, ...test.headers };
  const body = test.chunked ? new ReadableStream<Uint8Array>({
    start(stream) { stream.enqueue(bytes.subarray(0, 100)); stream.enqueue(bytes.subarray(100)); stream.close(); },
  }) : text;
  const response = await fetch(origin, {
    method: 'POST', body, headers, ...(test.chunked ? { duplex: 'half' } : {}),
    redirect: 'error', signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  const wire = await response.text();
  const responseHeaders = Object.fromEntries(response.headers);
  await record({
    surface: 'mcp_http', case: test.name,
    request: { headers, bytes: bytes.length, chunked: !!test.chunked, ...(bytes.length <= 4096 ? { body: text } : {}) },
    response: { status: response.status, headers: responseHeaders, body: wire },
  });
  assert.equal(response.status, test.status, test.name);
  for (const marker of [CANARY, SAFE_CANARY, UNSUPPORTED, UNSUPPORTED_LEGACY]) {
    assert(!JSON.stringify(responseHeaders).includes(marker), test.name);
    if (marker !== SAFE_CANARY || !test.allowSafeId) assert(!wire.includes(marker), test.name);
  }
  if (test.encoding === 'empty') {
    assert.equal(wire, '', test.name);
    return;
  }
  let json = wire;
  if (test.encoding === 'sse') {
    assert.equal(response.headers.get('content-type'), 'text/event-stream', test.name);
    assert.equal(response.headers.get('x-accel-buffering'), 'no', test.name);
    const event = /^event: message\ndata: (.+)\n\n$/.exec(wire);
    assert(event?.[1], test.name);
    json = event[1];
  } else {
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8', test.name);
  }
  const payload: unknown = JSON.parse(json);
  assert.deepEqual(payload, test.expected, test.name);
}

export async function checkHttpGate(origin: URL, record: RecordStep) {
  const ping = JSON.stringify(rpc('ping'));
  const call = { name: LOOKUP.name, arguments: { query: 'one-1' } };
  const legacyInit = { protocolVersion: UNSUPPORTED, capabilities: {}, clientInfo: { name: SAFE_CANARY, version: '0.1.0' } };
  const bodyError = { error: 'invalid_request', fields: ['body'] };
  const toolError = { isError: true, structuredContent: bodyError, content: [{ type: 'text', text: JSON.stringify(bodyError) }] };
  const tests: Case[] = [
    { name: 'G1 non-JSON content type', body: rpc('ping'), headers: { 'Content-Type': 'text/plain' }, status: 415, expected: { error: 'unsupported_media_type' } },
    { name: 'G1 precedes oversized body', body: 'x'.repeat(MCP_BODY_MAX_BYTES + 1), raw: true, headers: { 'Content-Type': 'text/plain' }, status: 415, expected: { error: 'unsupported_media_type' } },
    { name: 'G2 chunked UTF-8 exceeds byte limit', body: 'é'.repeat(MCP_BODY_MAX_BYTES / 2 + 1), raw: true, chunked: true, status: 413, expected: { error: 'too_large' } },
    { name: 'G2 exact byte limit', body: ping.padEnd(MCP_BODY_MAX_BYTES), raw: true, headers: { 'Content-Type': 'application/json; charset=utf-8' }, status: 200, expected: result({}), encoding: 'sse' },
    { name: 'G3 malformed JSON', body: CANARY, raw: true, status: 400, expected: invalid },
    { name: 'G3 batch', body: [rpc('ping')], status: 400, expected: invalid },
    { name: 'G3 wrong JSON-RPC version', body: { ...rpc('ping'), jsonrpc: CANARY }, status: 400, expected: invalid },
    { name: 'G3 non-string method', body: rpc([CANARY]), status: 400, expected: invalid },
    { name: 'G4 hostile ID', body: rpc('ping', {}, CANARY), status: 400, expected: invalid },
    { name: 'G4 overlong ID', body: rpc('ping', {}, 'a'.repeat(65)), status: 400, expected: invalid },
    { name: 'G4 fractional ID', body: rpc('ping', {}, 1.5), status: 400, expected: invalid },
    { name: 'G4 null ID', body: rpc('ping', {}, null), status: 400, expected: invalid },
    { name: 'G5 unknown method with valid ID', body: rpc(CANARY, {}, SAFE_CANARY), status: 200, expected: error(-32601, MESSAGES.method_not_found, SAFE_CANARY), allowSafeId: true },
    { name: 'G5 unknown notification', body: { jsonrpc: '2.0', method: CANARY }, status: 202, expected: null, encoding: 'empty' },
    { name: 'G6 malformed header version', body: rpc('ping'), headers: { 'MCP-Protocol-Version': CANARY }, status: 400, expected: invalid },
    { name: 'G6 malformed meta version', body: modern('server/discover', {}, CANARY), status: 400, expected: invalid },
    { name: 'G6 malformed initialize version', body: rpc('initialize', { ...legacyInit, protocolVersion: CANARY }), status: 400, expected: invalid },
    { name: 'G7 unknown tool name', body: rpc('tools/call', { ...call, name: CANARY }), status: 200, expected: error(-32602, MESSAGES.unknown_tool) },
    { name: 'G7 missing tool name', body: rpc('tools/call', {}), status: 200, expected: error(-32602, MESSAGES.unknown_tool) },
    { name: 'SDK JSON hostile Mcp-Method', body: modern('tools/call', call), headers: modernHeaders(CANARY, LOOKUP.name), status: 400, expected: mismatch },
    { name: 'SDK JSON hostile Mcp-Name', body: modern('tools/call', call), headers: modernHeaders('tools/call', CANARY), status: 400, expected: mismatch },
    { name: 'SDK JSON unsupported modern header and meta revision', body: modern('server/discover', {}, UNSUPPORTED), headers: modernHeaders('server/discover', undefined, UNSUPPORTED), status: 400, expected: { jsonrpc: '2.0', id: 7, error: JSONRPC_UNSUPPORTED_PROTOCOL_VERSION } },
    { name: 'SDK JSON date-shaped header mismatch', body: modern('server/discover'), headers: modernHeaders('server/discover', undefined, UNSUPPORTED), status: 400, expected: mismatch },
    { name: 'SDK JSON unknown legacy header revision', body: rpc('ping'), headers: { 'MCP-Protocol-Version': UNSUPPORTED_LEGACY }, status: 400, expected: error(-32000, MESSAGES.invalid_request) },
    { name: 'SDK SSE initialize negotiates a fixed legacy revision', body: rpc('initialize', legacyInit), status: 200, encoding: 'sse', expected: result({
      protocolVersion: PREFERRED_LEGACY, capabilities: { tools: { listChanged: false } }, serverInfo: { name: SERVICE_NAME, version: VERSION }, instructions: SERVER_INSTRUCTIONS,
    }) },
    { name: 'SDK SSE in-band method error', body: rpc('server/discover'), status: 200, encoding: 'sse', expected: error(-32601, MESSAGES.method_not_found) },
    { name: 'SDK SSE in-band invalid tool params', body: rpc('tools/call', { ...call, arguments: CANARY }), status: 200, encoding: 'sse', expected: result(toolError) },
    { name: 'SDK JSON in-band invalid tool params', body: modern('tools/call', { ...call, arguments: [CANARY] }), headers: modernHeaders('tools/call', LOOKUP.name), status: 200, expected: result({ ...toolError, resultType: 'complete', _meta: { [SERVER_INFO_META_KEY]: { name: SERVICE_NAME, version: VERSION } } }) },
    { name: 'SDK JSON factory throw', body: modern('tools/call', { name: SUBMIT.name, arguments: REVIEW }), headers: { ...modernHeaders('tools/call', SUBMIT.name), 'X-Smoke-Context': 'revoked' }, status: 500, expected: error(-32603, 'internal') },
    { name: 'SDK JSON legacy Accept error restores validated ID', body: rpc('ping'), headers: { Accept: 'application/json' }, status: 406, expected: error(-32000, MESSAGES.invalid_request) },
    { name: 'SDK JSON modern ping not found', body: modern('ping'), headers: modernHeaders('ping'), status: 404, expected: error(-32601, MESSAGES.method_not_found) },
    { name: 'SDK empty initialization acknowledgement', body: { jsonrpc: '2.0', method: 'notifications/initialized' }, status: 202, expected: null, encoding: 'empty' },
    { name: 'SDK empty cancellation acknowledgement', body: { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7, reason: CANARY } }, status: 202, expected: null, encoding: 'empty' },
  ];
  for (const test of tests) await exchange(origin, record, test);
  console.log(`PASS G1–G7 / SDK boundary: ${tests.length} HTTP exchanges, including hostile headers, unsupported revisions, and JSON + SSE errors`);
}

export async function checkCallerIsolation(origin: URL, record: RecordStep, cannedSubmission: object) {
  const body = modern('tools/call', { name: SUBMIT.name, arguments: REVIEW });
  const cases = await Promise.allSettled((['self_registered', 'invited', 'invalid'] as const).map(async (context) => {
    const outcome = context === 'invalid' ? { error: 'invalid_token' } : { ...cannedSubmission, reporter_kind: context };
    await exchange(origin, record, {
      name: `concurrent context: ${context}`, body,
      headers: { ...modernHeaders('tools/call', SUBMIT.name), 'X-Smoke-Context': context }, status: 200,
      expected: result({
        ...(context === 'invalid' ? { isError: true } : {}),
        content: [{ type: 'text', text: JSON.stringify(outcome) }], structuredContent: outcome,
        resultType: 'complete', _meta: { [SERVER_INFO_META_KEY]: { name: SERVICE_NAME, version: VERSION } },
      }),
    });
  }));
  for (const outcome of cases) if (outcome.status === 'rejected') throw outcome.reason;
  console.log('PASS request context: three concurrent requests sharing a JSON-RPC id kept their own callers/auth states');
}

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdir, mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { DEFAULT_INHERITED_ENV_VARS, StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import {
  ErrorBody, HTTP_TIMEOUT_MS, INPUT_JSON_SCHEMAS, REVIEWS_RESPONSE_MAX_BYTES,
  SERVER_INSTRUCTIONS, SERVICE_NAME, TOOLS, TOOLS_LIST_MAX_BYTES,
} from '@wom/contract';
import { CANNED_LOOKUP, CANNED_SUBMIT } from '@wom/contract/fixtures';
import { serveMcpStdio } from '../src/index.ts';
import { CALLS, CANARY, fixtureBackend, LOOKUP, REVIEW, SAFE_CANARY, SUBMIT, VERSION } from './fixture.ts';
import type { RecordStep } from './fixture.ts';
import { checkCallerIsolation, checkHttpGate, listenForSmoke, MODERN } from './http.ts';

type Era = 'legacy' | 'modern';
type Surface = 'mcp_stdio' | 'mcp_http';
type Session = { surface: Surface; era: Era; offline?: boolean; readOnly?: boolean };
const timeout = { timeout: HTTP_TIMEOUT_MS };

function noCanary(value: unknown) {
  const serialized = JSON.stringify(value);
  assert(!serialized.includes(CANARY) && !serialized.includes(SAFE_CANARY));
}

async function checkTools(client: Client, record: RecordStep, session: Session) {
  const listed = await client.listTools(undefined, timeout);
  const bytes = Buffer.byteLength(JSON.stringify(listed));
  await record({ ...session, case: 'tools/list', response: listed, bytes });
  const expected = session.readOnly ? TOOLS.slice(0, 3) : TOOLS;
  assert.deepEqual(listed.tools.map(({ name }) => name), expected.map(({ name }) => name));
  for (const [i, tool] of listed.tools.entries()) {
    const definition = expected[i];
    assert(definition);
    assert.equal(tool.title, definition.title);
    assert.equal(tool.description, definition.description);
    assert.deepEqual(tool.annotations, definition.annotations);
    assert.deepEqual(tool.inputSchema, INPUT_JSON_SCHEMAS[definition.operation]);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.outputSchema, undefined);
  }
  assert(bytes <= TOOLS_LIST_MAX_BYTES);
  return bytes;
}

async function checkCall(
  client: Client, record: RecordStep, session: Session, name: string, args: Record<string, unknown>, expected: object,
  isError = false, label = 'tool call',
) {
  const response = await client.callTool({ name, arguments: args }, timeout);
  await record({ ...session, case: label, request: { name, arguments: args }, response });
  noCanary(response);
  assert.equal(response.isError, isError ? true : undefined);
  const text = response.content[0];
  assert.equal(response.content.length, 1);
  assert(text?.type === 'text');
  assert.deepEqual(JSON.parse(text.text), response.structuredContent);
  assert.deepEqual(response.structuredContent, expected);
  if (isError) assert.deepEqual(ErrorBody.parse(response.structuredContent), expected);
  if (!isError && name === TOOLS[2].name) assert(Buffer.byteLength(text.text) <= REVIEWS_RESPONSE_MAX_BYTES);
}

async function runClient(
  transport: StdioClientTransport | StreamableHTTPClientTransport, session: Session, record: RecordStep,
) {
  const client = new Client({ name: 'wom-smoke', version: VERSION }, session.era === 'modern'
    ? { versionNegotiation: { mode: 'auto' } } : {});
  const failures: Error[] = [];
  client.onerror = (error) => failures.push(error);
  try {
    await client.connect(transport, timeout);
    const era = client.getProtocolEra();
    const version = client.getNegotiatedProtocolVersion();
    await record({ ...session, case: 'negotiated', protocolEra: era, protocolVersion: version });
    assert.equal(era, session.era);
    if (era === 'modern') assert.equal(version, MODERN);
    else assert.match(version ?? '', /^2025-/);
    assert.equal(client.getInstructions(), SERVER_INSTRUCTIONS);
    assert.deepEqual(client.getServerVersion(), { name: SERVICE_NAME, version: VERSION });
    assert.deepEqual(client.getServerCapabilities(), { tools: { listChanged: false } });

    const bytes = await checkTools(client, record, session);
    if (session.readOnly) {
      console.log(`PASS ${session.surface}/${era}: read-only lists 3 tools (${bytes} bytes)`);
      return;
    }
    for (const { tool, args, output } of CALLS) {
      const offlineError = session.offline === true && tool.annotations.openWorldHint;
      await checkCall(client, record, session, tool.name, args, offlineError ? { error: 'service_not_configured' } : output, offlineError);
    }
    if (session.offline) {
      console.log(`PASS ${session.surface}/${era}: offline catalog matches fixture; both review tools return service_not_configured`);
      return;
    }
    await checkCall(client, record, session, LOOKUP.name, { query: 'one-1', [CANARY]: CANARY },
      { error: 'invalid_request', fields: ['unknown_field'] }, true, 'unknown key');
    await checkCall(client, record, session, LOOKUP.name, { query: 'one-1', ['__proto__']: CANARY },
      { error: 'invalid_request', fields: ['unknown_field'] }, true, 'reserved unknown key');
    await checkCall(client, record, session, LOOKUP.name, { query: 'one-1', kind: CANARY },
      { error: 'invalid_request', fields: ['kind'] }, true, 'bad enum');
    await checkCall(client, record, session, SUBMIT.name, { ...REVIEW, review_rounds: CANARY },
      { error: 'invalid_request', fields: ['review_rounds'] }, true, 'number as text');
    await checkCall(client, record, session, SUBMIT.name, { ...REVIEW, first_pass: null },
      { error: 'invalid_request', fields: ['checks', 'first_pass'] }, true, 'cross-field failure');
    await checkCall(client, record, session, LOOKUP.name, { query: 'throw' },
      { error: 'internal' }, true, 'throwing backend');
    await checkCall(client, record, session, LOOKUP.name, { query: 'extra' },
      { error: 'internal' }, true, 'extra backend key');
    await checkCall(client, record, session, LOOKUP.name, { query: SAFE_CANARY }, CANNED_LOOKUP, false, 'valid lookup query is not echoed');
    assert.deepEqual(failures, []);
    console.log(`PASS ${session.surface}/${era} ${version}: 4 tools (${bytes} bytes); 4 equal results; fixed invalid_request/internal errors`);
  } finally {
    await client.close();
  }
}

async function runStdio(record: RecordStep, session: Session) {
  const home = await mkdtemp(join(tmpdir(), 'wom-mcp-smoke-'));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(import.meta.url), 'stdio-fixture', ...(session.offline ? ['--offline'] : []),
      ...(session.readOnly ? ['--read-only'] : [])],
    env: { ...Object.fromEntries(DEFAULT_INHERITED_ENV_VARS.map((key) => [key, ''])), HOME: home },
    cwd: home,
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (data: Buffer) => { stderr += data.toString(); });
  try {
    await runClient(transport, session, record);
    assert.equal(stderr, '');
  } finally {
    try { await transport.close(); } finally { await rm(home, { recursive: true, force: true }); }
  }
}

async function checkStdioBoundary(record: RecordStep, era: Era): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'wom-mcp-boundary-'));
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'stdio-fixture'], {
    cwd: home, env: { HOME: home },
  });
  const stopped = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => { stderr += text; });
  const timeout = setTimeout(() => child.kill(), HTTP_TIMEOUT_MS).unref();
  async function check(id: unknown, method: string, params: object, expected: object) {
    const request = { jsonrpc: '2.0', id, method, params };
    assert(child.stdin.write(JSON.stringify(request) + '\n'));
    const line = await lines.next();
    assert(!line.done, 'Missing fixed stdio reply');
    const response: unknown = JSON.parse(line.value);
    await record({ surface: 'mcp_stdio', case: 'protocol boundary', request, response });
    assert.deepEqual(response, expected);
    noCanary(response);
  }
  try {
    const error = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
    const clientInfo = { name: 'wom-smoke', version: VERSION };
    for (const key of ['experimental', 'extensions']) {
      const capabilities = { [key]: { [CANARY]: 'not-an-object' } };
      if (era === 'legacy') {
        await check(1, 'initialize', { protocolVersion: '2025-11-25', capabilities, clientInfo }, error(1, -32603, 'internal'));
      } else {
        await check(2, 'server/discover', { _meta: {
          'io.modelcontextprotocol/protocolVersion': MODERN,
          'io.modelcontextprotocol/clientCapabilities': capabilities,
          'io.modelcontextprotocol/clientInfo': clientInfo,
        } }, error(2, -32602, 'invalid_request'));
      }
    }
    for (const id of [CANARY, 'a'.repeat(5_000), SAFE_CANARY + '\u001b]0;test\u0007', null, 1.5, false, {}, [], Number.MAX_SAFE_INTEGER + 1, 1e300]) {
      await check(id, 'ping', {}, error(null, -32600, 'invalid_request'));
    }
    child.stdin.end();
    assert.deepEqual(await stopped, [0, null]);
    assert.equal(stderr, '');
    console.log(`PASS stdio/${era} capability diagnostics and invalid IDs use fixed replies`);
  } finally {
    clearTimeout(timeout);
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await stopped;
    await rm(home, { recursive: true, force: true });
  }
}

async function smoke() {
  await mkdir(new URL('../artifacts/', import.meta.url), { recursive: true });
  const transcript = await open(new URL('../artifacts/smoke.jsonl', import.meta.url), 'w');
  let seq = 0;
  const record: RecordStep = async (step) => { await transcript.appendFile(`${JSON.stringify({ seq: ++seq, ...step })}\n`); };
  try {
    for (const era of ['legacy', 'modern'] as const) await runStdio(record, { surface: 'mcp_stdio', era });
    await runStdio(record, { surface: 'mcp_stdio', era: 'legacy', offline: true });
    await runStdio(record, { surface: 'mcp_stdio', era: 'modern', readOnly: true });
    for (const era of ['legacy', 'modern'] as const) await checkStdioBoundary(record, era);
    const listener = await listenForSmoke();
    try {
      for (const era of ['legacy', 'modern'] as const) {
        await runClient(new StreamableHTTPClientTransport(listener.origin), { surface: 'mcp_http', era }, record);
      }
      await checkHttpGate(listener.origin, record);
      await checkCallerIsolation(listener.origin, record, CANNED_SUBMIT);
    } finally {
      await listener.close();
    }
    await record({ event: 'finished', status: 'pass', added_gate_methods: [] });
    console.log(`PASS transcript: packages/mcp/artifacts/smoke.jsonl (${seq} records; no additional G5 methods)`);
  } catch (error) {
    await record({ event: 'finished', status: 'fail' });
    throw error;
  } finally {
    await transcript.close();
  }
}

if (process.argv[2] === 'stdio-fixture') {
  serveMcpStdio(fixtureBackend(process.argv.includes('--offline')), { version: VERSION, readOnly: process.argv.includes('--read-only') });
} else {
  await smoke();
}

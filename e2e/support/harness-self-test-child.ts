// Test double for the test harness, not a fallback for either product bundle.
import assert from 'node:assert/strict';
import { lookup } from 'node:dns';
import { lookup as lookupAsync } from 'node:dns/promises';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { INPUT_JSON_SCHEMAS, LookupInput, SERVICE_NAME, SERVER_INSTRUCTIONS, TOOLS } from '@wom/contract';
import { CANNED_REGISTERED, createCannedBackend, FIXTURE_SNAPSHOT } from '@wom/contract/fixtures';

const backend = createCannedBackend();
const identity = { name: SERVICE_NAME, version: '0.1.0' };
const capabilities = { tools: { listChanged: false } };
const tools = TOOLS.map(({ name, title, description, annotations, operation }) => ({
  name, title, description, annotations, inputSchema: INPUT_JSON_SCHEMAS[operation],
}));
const modernMeta = { resultType: 'complete', _meta: { 'io.modelcontextprotocol/serverInfo': identity } };
const [command, ...argv] = process.argv.slice(2);
const json = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

type Rpc = { id?: number | string; method: string; params?: { arguments?: unknown } };
async function response(request: Rpc, modern: boolean) {
  if (request.id === undefined) return null;
  const metadata = modern ? modernMeta : {};
  let result: unknown;
  switch (request.method) {
    case 'initialize': result = { protocolVersion: '2025-11-25', capabilities, instructions: SERVER_INSTRUCTIONS, serverInfo: identity }; break;
    case 'server/discover': result = { supportedVersions: ['2026-07-28'], capabilities, instructions: SERVER_INSTRUCTIONS, ttlMs: 0, cacheScope: 'private', ...metadata }; break;
    case 'tools/list': result = { tools, ...(modern && { ttlMs: 0, cacheScope: 'private' }), ...metadata }; break;
    case 'tools/call': {
      const value = await backend.lookup(LookupInput.parse(request.params?.arguments));
      result = { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, ...metadata };
      break;
    }
    default: throw new Error('Unexpected self-test method');
  }
  return { jsonrpc: '2.0', id: request.id, result };
}

if (command === 'serve') {
  const dbPath = argv[argv.indexOf('--db') + 1];
  assert(dbPath && argv.includes('127.0.0.1') && argv.includes('0'));
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE proof(n INTEGER) STRICT; INSERT INTO proof VALUES (1)');
  const server = createServer(async (req, res) => {
    if (req.url === '/mcp') {
      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'application/json' }).end('{"error":"method_not_allowed"}');
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const modern = req.headers['mcp-protocol-version'] === '2026-07-28';
      const reply = await response(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Rpc, modern);
      if (reply === null) res.writeHead(202).end();
      else if (modern) res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
      else res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`event: message\ndata: ${JSON.stringify(reply)}\n\n`);
      return;
    }
    const registered = req.method === 'POST' && req.url === '/v1/reporters';
    res.writeHead(registered ? 201 : 200, {
      'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', 'wom-contract': '1',
      'cache-control': registered ? 'no-store' : 'public, max-age=60',
    }).end(JSON.stringify(registered ? CANNED_REGISTERED : { ok: true }));
  });
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    assert(address && typeof address !== 'string');
    json({ event: 'listening', host: address.address, port: address.port });
  });
} else if (command === 'mcp') {
  assert(!process.env.E2E_PARENT_ONLY && !process.env.USER, 'Expected isolated stdio environment');
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    const answer = await response(JSON.parse(line) as Rpc, false);
    if (answer !== null) json(answer);
  }
} else if (command === 'status') {
  assert(!process.env.E2E_PARENT_ONLY && !process.env.USER, 'Expected isolated CLI environment');
  const port = process.env.E2E_PROBE_PORT;
  if (port !== undefined) {
    const target = { host: '127.0.0.1', port: Number(port) };
    assert.throws(() => connect(target), /network_disabled/);
    assert.throws(() => lookup('127.0.0.1', () => {}), /network_disabled/);
    await assert.rejects(async () => lookupAsync('127.0.0.1'), /network_disabled/);
    await assert.rejects(fetch(`http://${target.host}:${target.port}/healthz`), { cause: new Error('network_disabled') });
  }
  json({
    contract: 1, version: identity.version, catalog_version: FIXTURE_SNAPSHOT.catalog_version,
    config_path: join(homedir(), '.config', 'wom'), url_configured: false, service_origin: null, url_source: 'none', token_stored: false, service: null,
  });
} else throw new Error('Unsupported harness self-test command');

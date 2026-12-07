import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BenchmarksOutput, CatalogVersion, CliConfigView, CliDone, CliRegistered, CliStatus, CliTokenRotated, DEFINITIONS, ENUMS, ErrorBody, EXIT_CODE, Health, InviteCode, InviteCreated, InviteList, IsoDate,
  JSONRPC_GATE_MESSAGES, JSONRPC_UNSUPPORTED_PROTOCOL_VERSION, LookupOutput, Month, OPERATION_SCHEMAS, PartialDate, ReporterDeleted,
  ReporterId, ReporterList, ReporterView, Registered, ReviewDeleted, ReviewId, ReviewReasoning, ReviewsOutput, Revision, SERVICE_NAME, SERVER_INSTRUCTIONS,
  ServiceUrl, Snapshot, StatusOutput, SubmitOutput, TOOLS, TokenRotated, URLS, Version, VOCAB, VocabOutput, REVIEWS_RESPONSE_MAX_BYTES, REVIEW_NOTICE,
} from '@wom/contract';
import { CANNED_REGISTERED, FIXTURE_SNAPSHOT } from '@wom/contract/fixtures';
import type { ZodType } from '@wom/contract';
import {
  LANDING_CONTENT_TYPE, LANDING_REFERRER_POLICY, LANDING_STYLE, landingContentSecurityPolicy, renderLandingPage,
} from '@wom/contract';
import { maybeJson, maybeObject } from './canary.ts';
import { assertToolList, object, parseMcpWire, toolOutput } from './mcp.ts';
import { ROOT } from './transcript.ts';
import type { Headers, SavedStep, Transcript } from './transcript.ts';

const baseStrings = new Set<string>([...Object.values(ENUMS).flat(), ...Object.values(DEFINITIONS), ...URLS, SERVICE_NAME, REVIEW_NOTICE]);
const grammars = [IsoDate, Month, PartialDate, Version, Revision, CatalogVersion];
const legacyVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07'];
const modernVersions = JSONRPC_UNSUPPORTED_PROTOCOL_VERSION.data.supported;
const maskedToken = 'wom_***';

type Registry = ReadonlySet<string>;
type Schema<T> = ZodType<T>;

function keys(value: Record<string, unknown>, required: string[], optional: string[] = []): void {
  assert(required.every((key) => Object.hasOwn(value, key)), 'Missing required response key');
  assert(Object.keys(value).every((key) => required.includes(key) || optional.includes(key)), 'Unexpected response key');
}

export function fixtureIds(): Registry {
  const { labs, models, harnesses, redirects, benchmarks } = FIXTURE_SNAPSHOT;
  return new Set([
    ...labs.map(({ id }) => id), ...models.flatMap(({ id, aliases }) => [id, ...aliases]),
    ...harnesses.flatMap(({ id, aliases }) => [id, ...aliases]), ...redirects.flatMap(({ from, to }) => [from, to]),
    ...benchmarks.map(({ id }) => id),
  ]);
}

function committedIds(): Registry {
  function rows(name: string): Record<string, unknown>[] {
    const parsed: unknown = JSON.parse(readFileSync(join(ROOT, 'catalog', 'registry', `${name}.json`), 'utf8'));
    assert(Array.isArray(parsed));
    return parsed.map(object);
  }
  function id(value: unknown): string {
    assert(typeof value === 'string');
    return value;
  }
  return new Set([
    ...rows('labs').map((row) => id(row.id)), ...rows('benchmarks').map((row) => id(row.id)),
    ...rows('redirects').flatMap((row) => [id(row.from), id(row.to)]),
    ...['models', 'harnesses'].flatMap((name) => rows(name).flatMap((row) => {
      assert(Array.isArray(row.aliases));
      return [id(row.id), ...row.aliases.map(id)];
    })),
  ]);
}

/** Strict schemas check keys and positions. This independent value walk adds membership and owner-only values. */
function data<T>(schema: Schema<T>, raw: unknown, ids: Registry, ownerOnly: readonly string[] = []): T {
  const parsed = schema.safeParse(raw);
  assert(parsed.success, 'Response failed its strict contract schema');
  // Do not let a parser that projects away a property hide an observed leaf.
  assert.deepEqual(parsed.data, raw, 'Contract parsing must preserve response data');
  visit(raw, '');
  return parsed.data;

  function visit(value: unknown, path: string): void {
    if (typeof value === 'string') {
      if (Object.is(schema, ReviewsOutput) && /^reviews\.\d+\.reasoning$/.test(path)) {
        assert(ReviewReasoning.safeParse(value).success, 'Invalid S10 reasoning');
      } else if (Object.is(schema, ReviewsOutput) && /^reviews\.\d+\.review_id$/.test(path)) {
        assert(ReviewId.safeParse(value).success, 'Invalid public review id');
      } else if (ownerOnly.includes(path)) {
        const rule = path === 'reporter_id' ? ReporterId : ReviewId;
        assert(rule.safeParse(value).success, 'Invalid server-minted id in owner response');
      } else {
        assert(baseStrings.has(value) || ids.has(value) || grammars.some((rule) => rule.safeParse(value).success),
          `Unapproved string leaf at ${path}`);
      }
    } else if (Array.isArray(value)) {
      value.forEach((entry, i) => visit(entry, `${path}.${i}`));
    } else if (maybeObject(value)) {
      for (const [key, entry] of Object.entries(object(value))) visit(entry, path ? `${path}.${key}` : key);
    }
  }
}

function vocab(value: unknown): void {
  assert.deepEqual(value, VOCAB, 'Vocabulary, definitions and review schema must equal the contract');
  assert(VocabOutput.safeParse(value).success);
}

const landingPolicy = landingContentSecurityPolicy(createHash('sha256').update(LANDING_STYLE).digest('base64'));

function checkHeaders(headers: Headers): void {
  for (const [name, value] of Object.entries(headers)) {
    let allowed = false;
    switch (name) {
      case 'content-type': allowed = ['application/json', 'application/json; charset=utf-8', 'text/event-stream', 'text/event-stream; charset=utf-8', LANDING_CONTENT_TYPE].includes(value); break;
      case 'content-security-policy': allowed = value === landingPolicy; break;
      case 'referrer-policy': allowed = value === LANDING_REFERRER_POLICY; break;
      case 'x-content-type-options': allowed = value === 'nosniff'; break;
      case 'wom-contract': allowed = value === '2'; break;
      case 'cache-control': allowed = ['no-store', 'public, max-age=60', 'public, max-age=3600', 'no-cache, no-transform'].includes(value); break;
      case 'etag': allowed = /^"[0-9a-f]{64}"$/.test(value); break;
      case 'retry-after': case 'content-length': allowed = /^\d+$/.test(value); break;
      case 'date': allowed = new Date(value).toUTCString() === value && value !== 'Invalid Date'; break;
      case 'connection': allowed = value === 'close' || value === 'keep-alive'; break;
      case 'keep-alive': allowed = /^timeout=\d+(?:, max=\d+)?$/.test(value); break;
      case 'transfer-encoding': allowed = value === 'chunked'; break;
      case 'x-accel-buffering': allowed = value === 'no'; break;
      case 'allow': allowed = /^(?:GET|POST|DELETE)(?:, ?(?:GET|POST|DELETE))*$/.test(value); break;
    }
    assert(allowed, 'Unexpected HTTP response header name or value');
  }
}

function serverInfo(raw: unknown): void {
  const value = object(raw);
  keys(value, ['name', 'version']);
  assert.equal(value.name, SERVICE_NAME);
  assert(Version.safeParse(value.version).success);
}

function capabilities(raw: unknown): void {
  const value = object(raw);
  keys(value, ['tools']);
  const tools = object(value.tools);
  keys(tools, [], ['listChanged']);
  assert(!Object.hasOwn(tools, 'listChanged') || typeof tools.listChanged === 'boolean');
}

function rpcResult(result: unknown, request: Record<string, unknown>, step: SavedStep, ids: Registry): void {
  const value = object(result);
  const extras = ['resultType', '_meta', 'ttlMs', 'cacheScope'];
  if (Object.hasOwn(value, 'resultType')) assert.equal(value.resultType, 'complete');
  if (Object.hasOwn(value, '_meta')) {
    const meta = object(value._meta);
    keys(meta, ['io.modelcontextprotocol/serverInfo']);
    serverInfo(meta['io.modelcontextprotocol/serverInfo']);
  }
  if (Object.hasOwn(value, 'ttlMs')) assert.equal(value.ttlMs, 0);
  if (Object.hasOwn(value, 'cacheScope')) assert.equal(value.cacheScope, 'private');
  switch (request.method) {
    case 'initialize':
      keys(value, ['protocolVersion', 'capabilities', 'serverInfo', 'instructions']);
      assert(legacyVersions.includes(value.protocolVersion as string));
      assert.equal(value.instructions, SERVER_INSTRUCTIONS);
      capabilities(value.capabilities);
      serverInfo(value.serverInfo);
      break;
    case 'server/discover':
      keys(value, ['supportedVersions', 'capabilities', 'instructions', '_meta'], extras);
      assert.deepEqual(value.supportedVersions, modernVersions);
      assert.equal(value.instructions, SERVER_INSTRUCTIONS);
      capabilities(value.capabilities);
      break;
    case 'tools/list':
      keys(value, ['tools'], extras);
      assertToolList(value, step.surface === 'mcp_stdio' && step.request.argv.includes('--read-only'));
      break;
    case 'tools/call': {
      keys(value, ['content', 'structuredContent'], ['isError', ...extras]);
      const tool = TOOLS.find((candidate) => candidate.name === object(request.params).name);
      assert(tool, 'Unknown tool must not produce a result');
      if (value.isError === true) {
        const error = data(ErrorBody, value.structuredContent, ids);
        toolOutput(value, ErrorBody, error.error);
      } else {
        const submit = tool.operation === 'submitReview';
        if (submit) {
          if (step.surface === 'mcp_http') assert.equal(step.request.headers.authorization, `Bearer ${maskedToken}`);
          else assert(step.surface === 'mcp_stdio' && step.scenario === 'E8', 'Unexpected owner response on stdio');
        }
        const schema: Schema<unknown> = OPERATION_SCHEMAS[tool.operation].output;
        data(schema, value.structuredContent, ids, submit ? ['review_id'] : []);
        toolOutput(value, schema);
        if (tool.operation === 'getReviews') {
          const text = object((value.content as unknown[])[0]).text as string;
          assert(Buffer.byteLength(text) <= REVIEWS_RESPONSE_MAX_BYTES);
        }
      }
      break;
    }
    case 'ping': keys(value, [], extras); break;
    default: assert.fail('Unexpected RPC success method');
  }
}

function rpc(rpc: Record<string, unknown>, request: Record<string, unknown> | undefined, step: SavedStep, ids: Registry): void {
  assert.equal(rpc.jsonrpc, '2.0');
  if (rpc.id !== null) {
    assert.equal(rpc.id, request?.id, 'A JSON-RPC id goes only back to its sender');
    assert(Number.isSafeInteger(rpc.id) || (typeof rpc.id === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(rpc.id)));
  }
  if (Object.hasOwn(rpc, 'result')) {
    keys(rpc, ['jsonrpc', 'id', 'result']);
    assert(request);
    assert.notEqual(rpc.id, null, 'A rejected request ID cannot accompany a result');
    assert.equal(rpc.id, request.id);
    rpcResult(rpc.result, request, step, ids);
    return;
  }
  keys(rpc, ['jsonrpc', 'id', 'error']);
  const error = object(rpc.error);
  keys(error, ['code', 'message'], ['data']);
  if (step.surface === 'mcp_stdio' && request && typeof request.method === 'string' && Object.hasOwn(request, 'id') &&
      !Number.isSafeInteger(request.id) && !(typeof request.id === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(request.id))) {
    assert.equal(rpc.id, null);
    assert.deepEqual(error, { code: -32600, message: JSONRPC_GATE_MESSAGES.invalid_request });
    return;
  }
  if (error.code === -32022) return assert.deepEqual(error, JSONRPC_UNSUPPORTED_PROTOCOL_VERSION);
  assert(!Object.hasOwn(error, 'data'), 'SDK error data must not escape');
  if (error.code === -32601) assert.equal(error.message, JSONRPC_GATE_MESSAGES.method_not_found);
  else if (error.code === -32603) assert.equal(error.message, 'internal');
  else if (error.code === -32602) {
    const tool = maybeObject(request?.params)?.name;
    assert.equal(error.message, request?.method === 'tools/call' && !TOOLS.some((item) => item.name === tool) ? 'unknown_tool' : 'invalid_request');
  } else {
    assert([-32700, -32600, -32000, -32001, -32020, -32021].includes(error.code as number));
    assert.equal(error.message, 'invalid_request');
  }
}

function ownerToken<T>(schema: Schema<T>, raw: unknown, ids: Registry): void {
  const body = object(raw);
  assert.equal(body.token, maskedToken, 'Saved owner token must be masked');
  // Restore a synthetic grammar-shaped value only to verify the strict route schema.
  const value = { ...body, token: CANNED_REGISTERED.token };
  const parsed = schema.safeParse(value);
  assert(parsed.success);
  assert.deepEqual(parsed.data, value);
  const { token: _token, ...rest } = body;
  // Registered and TokenRotated are already strictly checked, so this walk only needs string origins.
  for (const [key, item] of Object.entries(rest)) {
    if (key === 'reporter_id') assert(ReporterId.safeParse(item).success);
    else if (typeof item === 'string') assert(baseStrings.has(item) || ids.has(item));
  }
}

function rest(step: Extract<SavedStep, { surface: 'http' | 'mcp_http' }>, ids: Registry): void {
  const { request, response } = step;
  checkHeaders(response.headers);
  if (step.surface === 'mcp_http' && response.status === 202) return assert.equal(response.body, '');
  if (step.surface === 'mcp_http' && (response.headers['content-type']?.startsWith('text/event-stream') || maybeObject(maybeJson(response.body))?.jsonrpc === '2.0')) {
    rpc(parseMcpWire(response), maybeObject(maybeJson(request.body)), step, ids);
    return;
  }
  const path = request.path.split('?')[0];
  if (step.surface === 'http' && path === '/' && response.status === 200) {
    // The landing page is the one HTML response. It must be the reviewed page, byte for byte.
    assert.equal(request.method, 'GET');
    assert.equal(response.headers['content-type'], LANDING_CONTENT_TYPE);
    assert.equal(response.headers['content-security-policy'], landingPolicy);
    assert.equal(response.headers['referrer-policy'], LANDING_REFERRER_POLICY);
    assert.equal(response.body, renderLandingPage(null), 'The landing page must equal the reviewed page');
    return;
  }
  assert.notEqual(response.headers['content-type'], LANDING_CONTENT_TYPE, 'Only the landing page may be HTML');
  assert.equal(response.headers['content-security-policy'], undefined);
  const raw = JSON.parse(response.body) as unknown;
  if (response.status >= 400) return void data(ErrorBody, raw, ids);
  const auth = () => assert.equal(request.headers.authorization, `Bearer ${maskedToken}`, 'Expected an authenticated owner response');
  if (path !== undefined && /^\/v1\/reviews\/rev_[0-9a-f]{32}$/.test(path)) {
    assert.equal(request.method, 'DELETE');
    auth();
    data(ReviewDeleted, raw, ids);
    return;
  }
  switch (path) {
    case '/healthz': data(Health, raw, ids); break;
    case '/v1/status': data(StatusOutput, raw, ids); break;
    case '/v1/snapshot': data(Snapshot, raw, ids); break;
    case '/v1/vocab': vocab(raw); break;
    case '/v1/lookup': data(LookupOutput, raw, ids); break;
    case '/v1/benchmarks': data(BenchmarksOutput, raw, ids); break;
    case '/v1/reviews':
      if (request.method === 'POST') { auth(); data(SubmitOutput, raw, ids, ['review_id']); }
      else { assert(Buffer.byteLength(response.body) <= REVIEWS_RESPONSE_MAX_BYTES); data(ReviewsOutput, raw, ids); }
      break;
    case '/v1/reporters':
      assert.equal(request.method, 'POST');
      ownerToken(Registered, raw, ids);
      break;
    case '/v1/reporters/me':
      auth();
      if (request.method === 'DELETE') data(ReporterDeleted, raw, ids);
      else data(ReporterView, raw, ids, ['reporter_id']);
      break;
    case '/v1/reporters/me/token': auth(); ownerToken(TokenRotated, raw, ids); break;
    default: assert.fail('Unexpected REST success path');
  }
}

function cli(step: Extract<SavedStep, { surface: 'cli' | 'admin' }>, ids: Registry): void {
  const { stdout, stderr, exit_code } = step.response;
  if (stderr) {
    assert.equal(stdout, '');
    if (step.request.argv[0] === 'serve' && exit_code === 2) {
      const value = object(JSON.parse(stderr));
      keys(value, ['event', 'variable']);
      assert.equal(value.event, 'config_error');
      assert(['WOM_DB', 'WOM_SNAPSHOT_PATH', 'WOM_PUBLIC_ORIGIN'].some(key => key === value.variable));
      assert.equal(exit_code, 2);
      return;
    }
    const error = data(ErrorBody, JSON.parse(stderr), ids);
    assert.equal(exit_code, EXIT_CODE[error.error]);
    return;
  }
  const argv = step.request.argv[0] === '--url' ? step.request.argv.slice(2) : step.request.argv;
  const raw = JSON.parse(stdout) as unknown;
  switch (argv[0]) {
    case 'admin': {
      assert.equal(step.surface, 'admin');
      const args = argv[1] === '--db' ? argv.slice(3) : argv.slice(1);
      switch (args.slice(0, 2).join(' ')) {
        case 'invite create': {
          const value = object(raw);
          assert.equal(value.invite_code, 'inv_***');
          // The harness registers minted invite codes for exact-value masking.
          InviteCreated.parse({ ...value, invite_code: InviteCode.parse('inv_' + 'a'.repeat(22)) });
          break;
        }
        case 'invite list': InviteList.parse(raw); break;
        case 'reporter list': ReporterList.parse(raw); break;
        case 'reporter revoke':
        case 'reporter set-group': data(CliDone, raw, ids); break;
        default:
          assert(['backup', 'hide-review', 'unhide-review'].includes(args[0] ?? ''));
          data(CliDone, raw, ids);
      }
      break;
    }
    case 'lookup': {
      const lookup = data(LookupOutput, raw, ids);
      assert.equal(exit_code, lookup.status === 'not_found' ? 6 : 0);
      return;
    }
    case 'benchmarks': data(BenchmarksOutput, raw, ids); break;
    case 'reviews': data(ReviewsOutput, raw, ids); break;
    case 'submit': data(SubmitOutput, raw, ids, ['review_id']); break;
    case 'whoami': data(ReporterView, raw, ids, ['reporter_id']); break;
    case 'reporter': data(ReporterDeleted, raw, ids); break;
    case 'delete-review': data(ReviewDeleted, raw, ids); break;
    case 'vocab': vocab(raw); break;
    case 'register': data(CliRegistered, raw, ids, ['reporter_id']); break;
    case 'token': data(CliTokenRotated, raw, ids, ['reporter_id']); break;
    case 'status': {
      const status = CliStatus.parse(raw);
      if (status.service !== null) data(StatusOutput, status.service, ids);
      break;
    }
    case 'config':
      assert.equal(argv[1], 'show');
      assert(CliConfigView.safeParse(raw).success);
      break;
    default: assert.fail('Unexpected CLI success command');
  }
  assert.equal(exit_code, 0);
}

const routes = ['/', '/healthz', '/v1/status', '/v1/vocab', '/v1/snapshot', '/v1/lookup', '/v1/benchmarks', '/v1/reviews',
  '/v1/reviews/:review_id', '/v1/reporters', '/v1/reporters/me', '/v1/reporters/me/token', '/mcp', 'unmatched'];

function serviceLog(text: string): void {
  for (const line of text.split('\n').filter(Boolean)) {
    const data = object(JSON.parse(line));
    if (data.event === 'http_framing_rejected') keys(data, ['event']);
    else if (data.event === 'listening') {
      keys(data, ['event', 'host', 'port']);
      assert.equal(data.host, '127.0.0.1');
      assert(Number.isInteger(data.port) && (data.port as number) >= 1 && (data.port as number) <= 65_535);
    } else {
      keys(data, ['t', 'route', 'method', 'status', 'ms', 'reporter_id']);
      assert(typeof data.t === 'number' || (typeof data.t === 'string' && new Date(data.t).toISOString() === data.t));
      assert(routes.includes(data.route as string));
      assert(['GET', 'POST', 'DELETE'].includes(data.method as string));
      assert(Number.isInteger(data.status) && typeof data.ms === 'number' && data.ms >= 0);
      assert(data.reporter_id === null || ReporterId.safeParse(data.reporter_id).success);
    }
  }
}

export function walkResponse(step: SavedStep, ids: Registry): void {
  if (step.surface === 'mcp_stdio') {
    assert.equal(step.response.stderr ?? '', '', 'Stdio must not emit arbitrary text');
    if (step.response.message !== undefined) {
      assert(step.response.stdout, 'Missing stdio wire bytes');
      assert.deepEqual(JSON.parse(step.response.stdout), step.response.message);
      rpc(object(step.response.message), maybeObject(step.request.message), step, ids);
    } else assert.equal(step.response.stdout ?? '', '', 'Unexpected bytes outside a stdio response');
  } else if (step.surface === 'http' || step.surface === 'mcp_http') rest(step, ids);
  else cli(step, ids);
}

/** Read the same serialized steps that CI uploads, not results retained in memory. */
export function walkTranscript(transcript: Transcript): void {
  const steps = transcript.readSteps();
  assert(steps.length > 0, 'Expected a nonempty saved transcript');
  const fixture = fixtureIds();
  let real: Registry | undefined;
  for (const step of steps) {
    try {
      const ids = step.scenario === 'E14' ? real ??= committedIds() : fixture;
      walkResponse(step, ids);
    } catch (error) {
      throw new Error(`Leaf walk failed at step ${step.seq} (${step.scenario}/${step.surface})`, { cause: error });
    }
  }
  serviceLog(readFileSync(join(transcript.dir, 'service.log'), 'utf8'));
}

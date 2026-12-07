import { createHash } from 'node:crypto';
import { METHODS } from 'node:http';
import type { IncomingMessage } from 'node:http';
import {
  AUTH_FAILURES_PER_PREFIX_PER_HOUR, BenchmarksInput, BenchmarksOutput, CONTRACT_VERSION, ErrorBody, Health,
  HTTP_STATUS, LookupInput, LookupOutput, MCP_BODY_MAX_BYTES, READS_PER_PREFIX_PER_MINUTE,
  REST_BODY_MAX_BYTES, RegisterInput, Registered, ReporterDeleted, ReporterView, REVIEW_QUERY_FIELDS, ReviewDeleted, ReviewId, ReviewInput, ReviewsInput,
  ReviewsOutput, Snapshot, StatusOutput, SubmitOutput, TokenRotateInput, TokenRotated, VOCAB, VocabOutput,
  WomError, isJsonRequestType, parseInput, parseOutput, toWomError,
} from '@wom/contract';
import type { FieldName, McpFetch, ReporterId } from '@wom/contract';
import {
  LANDING_CONTENT_TYPE, LANDING_REFERRER_POLICY, LANDING_STYLE, landingContentSecurityPolicy, renderLandingPage,
} from '@wom/contract';
import { Hono } from 'hono';
import type { Context, Handler } from 'hono';
import type { ZodType } from '@wom/contract';
import type { ServiceConfig } from './config.ts';
import { PrefixLimit } from './limits.ts';
import { LOOPBACK_HOSTS, authorityHostname, clientPrefix } from './network.ts';
import { sha256 } from './secrets.ts';
import { requireCaller, runtimeOf } from './service.ts';
import type { Service } from './service.ts';
import { HOUR_MS, MINUTE_MS } from './time.ts';

type HttpBindings = { incoming: IncomingMessage };
type Env = { Bindings: HttpBindings | undefined; Variables: { private: boolean; reporter: ReporterId; body: Buffer<ArrayBuffer> } };
type Ctx = Context<Env>;
const JSON_TYPE = 'application/json; charset=utf-8';
const EVENT_STREAM = 'text/event-stream; charset=utf-8';
const contract = String(CONTRACT_VERSION);

function responseHeaders(c: Ctx, contentType: string, etag?: string): Headers {
  return new Headers({
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Wom-Contract': contract,
    'Cache-Control': c.get('private') ? 'no-store' : etag === undefined ? 'public, max-age=60' : 'public, max-age=3600',
    ...(etag === undefined ? {} : { ETag: etag }),
  });
}

function respond(c: Ctx, schema: ZodType, value: unknown, status = 200, staticResource = false): Response {
  const validated = parseOutput(schema, value);
  const text = JSON.stringify(validated);
  const headers = responseHeaders(c, JSON_TYPE, staticResource ? `"${sha256(text)}"` : undefined);
  if (schema === ErrorBody) {
    const error = validated as ErrorBody;
    if (error.error === 'rate_limited') headers.set('Retry-After', String(error.retry_after_s));
  }
  return new Response(text, { status, headers });
}

function failure(c: Ctx, cause: unknown): Response {
  try {
    const error = toWomError(cause);
    const status = HTTP_STATUS[error.code];
    if (status != null) return respond(c, ErrorBody, error.toBody(), status);
  } catch {
    // A malformed error object must not escape the same egress boundary.
  }
  return respond(c, ErrorBody, { error: 'internal' }, 500);
}

function query(c: Ctx, allowed: readonly FieldName[] = []): Record<string, unknown> {
  const parsed: Record<string, unknown> = {};
  for (const [key, value] of new URL(c.req.url).searchParams) {
    const field = allowed.find((field) => key === (field === 'query' ? 'q' : field));
    if (field === undefined) throw new WomError('invalid_request', { fields: ['unknown_field'] });
    if (Object.hasOwn(parsed, field)) throw new WomError('invalid_request', { fields: [field] });
    if ((field === 'limit' || field === 'window_days' || field === 'offset') && /^(0|[1-9]\d*)$/.test(value)) {
      parsed[field] = Number(value);
    } else if (field === 'mine' && (value === 'true' || value === 'false')) {
      parsed[field] = value === 'true';
    } else {
      parsed[field] = value;
    }
  }
  return parsed;
}

async function readPostBody(request: Request, limit: number): Promise<Buffer<ArrayBuffer>> {
  const length = request.headers.get('content-length');
  if (length !== null && Number(length) > limit) throw new WomError('too_large');
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        throw new WomError('too_large');
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof WomError) throw error;
    throw new WomError('invalid_request', { fields: ['body'] });
  } finally {
    reader.releaseLock();
  }
}

function json(c: Ctx): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(c.get('body'))) as unknown;
  } catch {
    throw new WomError('invalid_request', { fields: ['body'] });
  }
}

function hostHeader(c: Ctx): string | undefined {
  if (c.env?.incoming === undefined) return c.req.header('host');
  // The listener uses a fixed URL authority. Validate the original header
  // and reject duplicate Host fields.
  const hosts = c.env.incoming.headersDistinct.host;
  return hosts?.length === 1 ? hosts[0] : undefined;
}

function mcpResponse(c: Ctx, res: Response): Response {
  // The callback owns the protocol/SDK body validation. Only fixed media types
  // cross this boundary; no callback-authored header or status text is copied.
  if (res.status === 401) throw new WomError('internal');
  const format = res.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (res.status !== 202 && format !== 'application/json' && format !== 'text/event-stream') throw new WomError('internal');
  const sse = format === 'text/event-stream';
  const headers = responseHeaders(c, sse ? EVENT_STREAM : JSON_TYPE);
  if (sse) headers.set('X-Accel-Buffering', 'no');
  return new Response(res.body, { status: res.status, headers });
}

export function createApp({ service, config, mcpFetch }: {
  service: Service;
  config: ServiceConfig;
  mcpFetch: McpFetch | null;
}): { fetch(request: Request, env?: unknown): Response | Promise<Response> } {
  const runtime = runtimeOf(service);
  const app = new Hono<Env>();
  const routes = new Map<string, Set<string>>();
  const privateRoutes = new Set<string>();
  const allowedOrigins = new Set(config.allowedOrigins);
  const publicHost = config.publicOrigin === undefined ? null : new URL(config.publicOrigin).hostname;
  const reads = new PrefixLimit(READS_PER_PREFIX_PER_MINUTE, MINUTE_MS);
  const failures = new PrefixLimit(AUTH_FAILURES_PER_PREFIX_PER_HOUR, HOUR_MS, 'block-new');
  const inviteFailures = new PrefixLimit(AUTH_FAILURES_PER_PREFIX_PER_HOUR, HOUR_MS, 'block-new');

  function route(method: 'GET' | 'POST' | 'DELETE', path: string, handler: Handler<Env>, isPrivate = false): void {
    const methods = routes.get(path) ?? new Set<string>();
    methods.add(method);
    routes.set(path, methods);
    if (isPrivate) privateRoutes.add(path);
    app.on(method, path, handler);
  }
  function prefix(c: Ctx): string {
    return clientPrefix(c.req.raw.headers.get('x-forwarded-for'), config.trustedProxyHops, c.env?.incoming?.socket.remoteAddress);
  }
  function hasBearer(header: string | undefined): boolean {
    return header !== undefined && /^bearer(?:[ \t]|$)/i.test(header);
  }
  function authenticate(c: Ctx) {
    const header = c.req.header('authorization');
    const ms = runtime.monotonic();
    const network = hasBearer(header) ? prefix(c) : null;
    const ctx = service.authenticate(header);
    if (network !== null && ctx.auth === 'invalid') failures.record(network, ms);
    if (ctx.caller !== null) c.set('reporter', ctx.caller.reporter_id);
    return ctx;
  }
  const publicBackend = service.backendFor({ auth: 'none', caller: null });

  app.notFound((c) => failure(c, new WomError('not_found')));
  app.onError((error, c) => failure(c, error));
  app.use('*', async (c, next) => {
    const start = performance.now();
    const requestPath = c.req.path;
    const path = /^\/v1\/reviews\/[^/]+$/.test(requestPath) ? '/v1/reviews/:review_id' : requestPath;
    const methods = routes.get(path);
    try {
      c.set('private', c.req.raw.headers.has('authorization') || privateRoutes.has(path) || path === '/v1/reviews');
      if (path !== '/healthz') {
        const host = authorityHostname(hostHeader(c));
        if (host === null || (host !== publicHost && !LOOPBACK_HOSTS.includes(host))) throw new WomError('host_not_allowed');
      }
      const origin = c.req.header('origin');
      if (origin !== undefined && !allowedOrigins.has(origin)) throw new WomError('origin_not_allowed');
      if (methods === undefined) {
        await next();
        return;
      }
      const method = c.req.method;
      if (!methods.has(method)) throw new WomError('method_not_allowed');
      if ((method === 'GET' && (path === '/v1/lookup' || path === '/v1/benchmarks' || path === '/v1/reviews')) || path === '/mcp') {
        reads.record(prefix(c), runtime.monotonic());
      }
      if (hasBearer(c.req.header('authorization'))) failures.check(prefix(c), runtime.monotonic());
      if (method === 'POST') {
        const limit = path === '/mcp' ? MCP_BODY_MAX_BYTES : REST_BODY_MAX_BYTES;
        const jsonType = isJsonRequestType(c.req.header('content-type'));
        if (path === '/mcp' && !jsonType) throw new WomError('unsupported_media_type');
        c.set('body', await readPostBody(c.req.raw, limit));
        if (!jsonType) throw new WomError('unsupported_media_type');
      }
      const version = c.req.header('wom-contract');
      if (version !== undefined && version !== contract) throw new WomError('unsupported_contract');
      await next();
    } catch (error) {
      c.res = failure(c, error);
    } finally {
      console.log(JSON.stringify({
        t: new Date().toISOString(), route: methods === undefined ? 'unmatched' : path,
        method: METHODS.find((method) => method === c.req.method) ?? 'unmatched', status: c.res.status,
        ms: Math.round(performance.now() - start), reporter_id: c.get('reporter') ?? null,
      }));
    }
  });

  // The landing page is fixed when the service starts. Its query string is ignored and never read.
  const landingPage = renderLandingPage(config.publicOrigin);
  const landingPolicy = landingContentSecurityPolicy(createHash('sha256').update(LANDING_STYLE).digest('base64'));
  route('GET', '/', (c) => {
    const headers = responseHeaders(c, LANDING_CONTENT_TYPE);
    headers.set('Content-Security-Policy', landingPolicy);
    headers.set('Referrer-Policy', LANDING_REFERRER_POLICY);
    return new Response(landingPage, { status: 200, headers });
  });
  route('GET', '/healthz', (c) => {
    query(c);
    return respond(c, Health, { ok: true });
  });
  route('GET', '/v1/status', (c) => {
    query(c);
    return respond(c, StatusOutput, runtime.status);
  });
  route('GET', '/v1/vocab', (c) => {
    query(c);
    return respond(c, VocabOutput, VOCAB, 200, true);
  });
  route('GET', '/v1/snapshot', (c) => {
    query(c);
    return respond(c, Snapshot, runtime.snapshot, 200, true);
  });
  route('GET', '/v1/lookup', async (c) => {
    const input = parseInput(LookupInput, query(c, ['query', 'kind', 'limit']));
    return respond(c, LookupOutput, await publicBackend.lookup(input));
  });
  route('GET', '/v1/benchmarks', async (c) => {
    const input = parseInput(BenchmarksInput, query(c, ['model', 'harness', 'benchmark', 'limit']));
    return respond(c, BenchmarksOutput, await publicBackend.getBenchmarks(input));
  });
  route('GET', '/v1/reviews', async (c) => {
    const input = parseInput(ReviewsInput, query(c, REVIEW_QUERY_FIELDS));
    const backend = input.mine === true ? service.backendFor(authenticate(c)) : publicBackend;
    return respond(c, ReviewsOutput, await backend.getReviews(input));
  });
  route('POST', '/v1/reviews', (c) => {
    const caller = requireCaller(authenticate(c));
    query(c);
    const input = parseInput(ReviewInput, json(c));
    const result = runtime.submit(caller, input, c.req.header('idempotency-key'));
    return respond(c, SubmitOutput, result.output, result.created ? 201 : 200);
  });
  route('DELETE', '/v1/reviews/:review_id', (c) => {
    const caller = requireCaller(authenticate(c));
    query(c);
    const id = ReviewId.safeParse(c.req.param('review_id'));
    if (!id.success) throw new WomError('unknown_review');
    return respond(c, ReviewDeleted, runtime.removeReview(caller, id.data));
  }, true);
  route('POST', '/v1/reporters', (c) => {
    query(c);
    const body = json(c);
    const inviteAttempt = config.registration !== 'closed' && typeof body === 'object' && body !== null && Object.hasOwn(body, 'invite_code');
    const network = prefix(c);
    const ms = runtime.monotonic();
    if (inviteAttempt) inviteFailures.check(network, ms);
    try {
      const input = parseInput(RegisterInput, body);
      return respond(c, Registered, runtime.register(input, network), 201);
    } catch (error) {
      if (inviteAttempt && error instanceof WomError && (error.code === 'invalid_invite' || error.fields?.includes('invite_code'))) {
        inviteFailures.record(network, ms);
      }
      throw error;
    }
  }, true);
  route('GET', '/v1/reporters/me', (c) => {
    const caller = requireCaller(authenticate(c));
    query(c);
    return respond(c, ReporterView, runtime.view(caller));
  }, true);
  route('POST', '/v1/reporters/me/token', (c) => {
    const caller = requireCaller(authenticate(c));
    query(c);
    parseInput(TokenRotateInput, json(c));
    return respond(c, TokenRotated, runtime.rotate(caller));
  }, true);
  route('DELETE', '/v1/reporters/me', (c) => {
    const caller = requireCaller(authenticate(c));
    query(c);
    return respond(c, ReporterDeleted, runtime.remove(caller));
  }, true);
  route('POST', '/mcp', async (c) => {
    query(c);
    if (mcpFetch === null) throw new WomError('not_found');
    const incoming = c.req.raw;
    const request = new Request(incoming.url, { method: 'POST', headers: incoming.headers, body: c.get('body'), signal: incoming.signal });
    return mcpResponse(c, await mcpFetch(request, () => authenticate(c)));
  });

  return { fetch: (request, env) => app.fetch(request, env as HttpBindings | undefined) };
}

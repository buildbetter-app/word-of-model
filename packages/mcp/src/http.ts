import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  createMcpHandler,
  isJsonContentType,
  PROTOCOL_VERSION_META_KEY,
  SERVER_INFO_META_KEY,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '@modelcontextprotocol/server';
import {
  ErrorBody,
  HTTP_STATUS,
  JSONRPC_GATE_MESSAGES as MESSAGES,
  JSONRPC_UNSUPPORTED_PROTOCOL_VERSION,
  MCP_BODY_MAX_BYTES,
  OPERATION_SCHEMAS,
  ReviewsInput,
  ReviewInput,
  isJsonRequestType,
  parseOutput,
  SERVER_INSTRUCTIONS,
  SERVICE_NAME,
  Version,
  WomError,
} from '@wom/contract';
import type { AuthState, Backend, Caller, McpFetch, Operation } from '@wom/contract';
import { fixedSdkError, isObject, isRpcId } from './protocol.ts';
import { buildMcpServer, CAPABILITIES, INTERNAL_ERROR, prepareToolArguments, TOOL_LIST, TOOL_OPERATIONS, toolResult } from './tools.ts';

const GATE_METHODS = new Set([
  'initialize', 'notifications/initialized', 'notifications/cancelled', 'ping', 'server/discover', 'tools/list', 'tools/call',
]);
const SDK_ERROR_STATUSES = new Set([200, 400, 404, 405, 406, 413, 415, 500]);
const REVISION_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const JSON_TYPE = 'application/json; charset=utf-8';
const SSE_TYPE = 'text/event-stream';

type RpcId = string | number;
type RpcError = { code: number; message: string; data?: typeof JSONRPC_UNSUPPORTED_PROTOCOL_VERSION.data };
type Encoding = 'json' | 'sse';
type GatedRequest = {
  id: RpcId | null;
  method: string;
  body: Record<string, unknown>;
  text: string;
  operation?: Operation;
  requiresAuth: boolean;
};

function protocolResponse(message: object, status: number, encoding: Encoding): Response {
  if (encoding === 'json') return Response.json(message, { status, headers: { 'Content-Type': JSON_TYPE } });
  return new Response(`event: message\ndata: ${JSON.stringify(message)}\n\n`, {
    status,
    headers: { 'Content-Type': SSE_TYPE, 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' },
  });
}

function rpcError(id: RpcId | null, status: number, error: RpcError, encoding: Encoding = 'json'): Response {
  return protocolResponse({ jsonrpc: '2.0', id, error }, status, encoding);
}

function invalidRequest(): Response {
  return rpcError(null, 400, { code: -32600, message: MESSAGES.invalid_request });
}

function contractError(error: 'method_not_allowed' | 'unsupported_media_type' | 'too_large'): Response {
  return Response.json(parseOutput(ErrorBody, { error }), {
    status: HTTP_STATUS[error], headers: { 'Content-Type': JSON_TYPE },
  });
}

/** Cap the actual bytes rather than relying on Content-Length or a string's length. */
async function readRequestText(request: Request): Promise<string | null> {
  if (request.body === null) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size));
      size += value.byteLength;
      if (size > MCP_BODY_MAX_BYTES) return null;
      chunks.push(value);
    }
  } finally {
    // The HTTP adapter owns draining the rejected body. Cancelling its stream
    // here could close the socket before it writes the 413.
    reader.releaseLock();
  }
}

async function gate(request: Request): Promise<GatedRequest | Response> {
  if (request.method !== 'POST') return contractError('method_not_allowed');
  if (!isJsonRequestType(request.headers.get('content-type'))) return contractError('unsupported_media_type'); // G1
  let text: string | null;
  let body: unknown;
  try {
    text = await readRequestText(request);
    if (text === null) return contractError('too_large'); // G2
    body = JSON.parse(text);
  } catch {
    return invalidRequest();
  }
  if (!isObject(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string') return invalidRequest(); // G3
  const { id, method } = body;
  if (id !== undefined && !isRpcId(id)) return invalidRequest(); // G4
  if (!GATE_METHODS.has(method)) { // G5
    return id === undefined
      ? new Response(null, { status: 202 })
      : rpcError(id, 200, { code: -32601, message: MESSAGES.method_not_found });
  }
  const params = isObject(body.params) ? body.params : undefined;
  const meta = isObject(params?._meta) ? params._meta : undefined;
  const versions = [
    request.headers.get('mcp-protocol-version') ?? undefined,
    meta?.[PROTOCOL_VERSION_META_KEY],
    method === 'initialize' ? params?.protocolVersion : undefined,
  ];
  if (versions.some((value) => value !== undefined && (typeof value !== 'string' || !REVISION_PATTERN.test(value)))) {
    return invalidRequest(); // G6
  }
  let operation: Operation | undefined;
  let requiresAuth = false;
  if (method === 'tools/call') { // G7
    operation = typeof params?.name === 'string' ? TOOL_OPERATIONS.get(params.name) : undefined;
    if (operation === undefined || params === undefined) return rpcError(id ?? null, 200, { code: -32602, message: MESSAGES.unknown_tool });
    requiresAuth = (operation === 'submitReview' && ReviewInput.safeParse(params.arguments).success) ||
      (operation === 'getReviews' && ReviewsInput.safeParse(params.arguments).data?.mine === true);
    prepareToolArguments(params);
  }
  return { id: id ?? null, method, body, text, operation, requiresAuth };
}

/** A stateless legacy exchange has one complete data event, never a subscription. */
function singleEventData(text: string): string {
  const events = text.replace(/\r\n?/g, '\n').split('\n\n');
  if (events.pop() !== '') throw new WomError('internal');
  let payload: string | undefined;
  for (const event of events) {
    const data = event.split('\n').flatMap((line) => {
      if (line === 'data') return [''];
      return line.startsWith('data:') ? [line.slice(5).replace(/^ /, '')] : [];
    });
    if (data.length === 0) continue;
    if (payload !== undefined) throw new WomError('internal');
    payload = data.join('\n');
  }
  if (payload === undefined) throw new WomError('internal');
  return payload;
}

function resultCore(result: Record<string, unknown>, request: GatedRequest, serverInfo: object): object | undefined {
  switch (request.method) {
    case 'initialize':
      if (typeof result.protocolVersion === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(result.protocolVersion)) {
        return { protocolVersion: result.protocolVersion, capabilities: CAPABILITIES, serverInfo, instructions: SERVER_INSTRUCTIONS };
      }
      return;
    case 'server/discover':
      return { supportedVersions: JSONRPC_UNSUPPORTED_PROTOCOL_VERSION.data.supported, capabilities: CAPABILITIES, instructions: SERVER_INSTRUCTIONS };
    case 'tools/list': return { tools: TOOL_LIST };
    case 'ping': return {};
    case 'tools/call': {
      if (request.operation === undefined) return;
      const isError = result.isError === true;
      const schema = isError ? ErrorBody : OPERATION_SCHEMAS[request.operation].output;
      const output = schema.safeParse(result.structuredContent);
      return output.success ? toolResult(output.data, isError) : undefined;
    }
  }
}

function isSafeResult(result: unknown, request: GatedRequest, serverInfo: object): boolean {
  if (!isObject(result)) return false;
  const core = resultCore(result, request, serverInfo);
  if (core === undefined) return false;
  if (result.resultType !== 'complete') return isDeepStrictEqual(result, core);

  // Modern wire metadata is also closed. In particular, a tools/call reply
  // containing SDK-authored text but no validated structuredContent never passes.
  const cacheable = request.method === 'server/discover' || request.method === 'tools/list';
  if (cacheable && (typeof result.ttlMs !== 'number' || !Number.isSafeInteger(result.ttlMs) || result.ttlMs < 0 ||
    (result.cacheScope !== 'private' && result.cacheScope !== 'public'))) return false;
  return isDeepStrictEqual(result, {
    ...core,
    resultType: 'complete',
    _meta: { [SERVER_INFO_META_KEY]: serverInfo },
    ...(cacheable ? { ttlMs: result.ttlMs, cacheScope: result.cacheScope } : {}),
  });
}

async function checkSdkResponse(response: Response, request: GatedRequest, serverInfo: object): Promise<Response> {
  if (response.status === 202 && request.id === null && (await response.arrayBuffer()).byteLength === 0) {
    return new Response(null, { status: 202 });
  }
  const type = response.headers.get('content-type');
  const isSse = type?.split(';', 1)[0]?.trim().toLowerCase() === SSE_TYPE;
  if (!SDK_ERROR_STATUSES.has(response.status) || (!isSse && !isJsonContentType(type))) {
    if (!response.bodyUsed) void response.body?.cancel().catch(() => {});
    throw new WomError('internal');
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await response.arrayBuffer());
  const message: unknown = JSON.parse(isSse ? singleEventData(text) : text);
  if (!isObject(message) || message.jsonrpc !== '2.0' || Object.keys(message).length !== 3) {
    throw new WomError('internal');
  }
  const encoding = isSse ? 'sse' : 'json';
  if (isObject(message.error) && !Object.hasOwn(message, 'result') && (message.id === null || isRpcId(message.id)) &&
    typeof message.error.message === 'string') {
    const error = fixedSdkError(message.error.code);
    if (error !== undefined) return rpcError(request.id, response.status, error, encoding);
  } else if (response.status === 200 && request.id !== null && message.id === request.id &&
    isSafeResult(message.result, request, serverInfo)) {
    return protocolResponse({ jsonrpc: '2.0', id: request.id, result: message.result }, 200, encoding);
  }
  throw new WomError('internal');
}

export function createMcpFetch(o: {
  backendFor(ctx: { caller: Caller | null; auth: AuthState }): Backend;
  version: string;
}): McpFetch {
  const version = parseOutput(Version, o.version);
  const serverInfo = { name: SERVICE_NAME, version };
  const contexts = new Map<string, Parameters<McpFetch>[1]>();
  const sdk = createMcpHandler(({ authInfo }) => {
    const key = authInfo?.clientId;
    if (key === undefined) throw new WomError('internal');
    const ctx = contexts.get(key);
    contexts.delete(key);
    if (ctx === undefined) throw new WomError('internal');
    return buildMcpServer(o.backendFor(ctx()), { version, readOnly: false });
  }, { legacy: 'stateless', responseMode: 'json', maxRequestBodySize: MCP_BODY_MAX_BYTES });

  return async (request, authorize) => {
    let id: RpcId | null = null;
    let key: string | undefined;
    try {
      const checked = await gate(request);
      if (checked instanceof Response) return checked;
      id = checked.id;
      const sdkRequest = new Request(request.url, {
        method: request.method, headers: request.headers, body: checked.text, signal: request.signal,
      });
      key = randomUUID();
      contexts.set(key, checked.requiresAuth ? authorize : () => ({ caller: null, auth: 'none' }));
      const response = await sdk.fetch(sdkRequest, {
        authInfo: { token: '', clientId: key, scopes: [] }, parsedBody: checked.body,
      });
      return await checkSdkResponse(response, checked, serverInfo);
    } catch {
      return rpcError(id, 500, { code: -32603, message: INTERNAL_ERROR.error });
    } finally {
      if (key !== undefined) contexts.delete(key); // The SDK may reject before calling the factory.
    }
  };
}

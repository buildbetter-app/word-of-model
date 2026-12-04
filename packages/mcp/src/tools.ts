import { McpServer, ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';
import type { CallToolResult } from '@modelcontextprotocol/server';
import {
  ErrorBody,
  INPUT_JSON_SCHEMAS,
  JSONRPC_GATE_MESSAGES,
  OPERATION_SCHEMAS,
  parseInput,
  parseOutput,
  SERVER_INSTRUCTIONS,
  SERVICE_NAME,
  TOOLS,
  toWomError,
  Version,
} from '@wom/contract';
import type { Backend, Operation } from '@wom/contract';
import type { ZodType } from '@wom/contract';
import { isObject } from './protocol.ts';

const tools = TOOLS.map(({ operation, ...tool }) => ({
  operation,
  definition: { ...tool, inputSchema: INPUT_JSON_SCHEMAS[operation] },
}));

export const TOOL_LIST = tools.map(({ definition }) => definition);
export const TOOL_OPERATIONS: ReadonlyMap<string, Operation> = new Map(
  tools.map(({ operation, definition }) => [definition.name, operation]),
);
export const CAPABILITIES = { tools: { listChanged: false } };
export const INTERNAL_ERROR = parseOutput(ErrorBody, { error: 'internal' });

// The SDK requires a record before invoking even the explicit params handler.
// Preserve the invalid shape using the replacement's identity, which survives
// the SDK's shallow params copy. There is no wire sentinel.
const malformedArguments = new WeakSet<object>();
export function prepareToolArguments(params: Record<string, unknown>): void {
  if (typeof params.name !== 'string' || !TOOL_OPERATIONS.has(params.name) ||
      !Object.hasOwn(params, 'arguments') || isObject(params.arguments)) return;
  const replacement = {};
  malformedArguments.add(replacement);
  params.arguments = replacement;
}

function advertiseOnly(schema: Record<string, unknown>) {
  return {
    '~standard': {
      version: 1 as const,
      vendor: 'wom',
      validate: (value: unknown) => ({ value }),
      jsonSchema: { input: () => schema, output: () => schema },
    },
  };
}

export function toolResult(output: Record<string, unknown>, isError = false): CallToolResult {
  return {
    ...(isError ? { isError: true } : {}),
    content: [{ type: 'text', text: JSON.stringify(output) }],
    structuredContent: output,
  };
}

function respond<T extends Record<string, unknown>>(schema: ZodType<T>, value: unknown, isError = false): CallToolResult {
  try {
    return toolResult(parseOutput(schema, value), isError);
  } catch {
    return toolResult({ ...INTERNAL_ERROR }, true);
  }
}

type ToolHandler = (args: unknown) => Promise<CallToolResult>;

function toolHandler<I, O extends Record<string, unknown>>(
  schemas: { input: ZodType<I>; output: ZodType<O> },
  run: (input: I) => Promise<O>,
): ToolHandler {
  return async (args) => {
    try {
      const input = parseInput(schemas.input, args);
      return respond(schemas.output, await run(input));
    } catch (error) {
      try {
        return respond(ErrorBody, toWomError(error).toBody(), true);
      } catch {
        return toolResult({ ...INTERNAL_ERROR }, true);
      }
    }
  };
}

export function buildMcpServer(backend: Backend, o: { version: string; readOnly: boolean }): McpServer {
  const server = new McpServer(
    { name: SERVICE_NAME, version: parseOutput(Version, o.version) },
    { instructions: SERVER_INSTRUCTIONS, capabilities: CAPABILITIES },
  );
  const handlers = {
    lookup: toolHandler(OPERATION_SCHEMAS.lookup, (input) => backend.lookup(input)),
    getBenchmarks: toolHandler(OPERATION_SCHEMAS.getBenchmarks, (input) => backend.getBenchmarks(input)),
    getReviews: toolHandler(OPERATION_SCHEMAS.getReviews, (input) => backend.getReviews(input)),
    submitReview: toolHandler(OPERATION_SCHEMAS.submitReview, (input) => backend.submitReview(input)),
  };
  const registered = new Map<string, ToolHandler>();
  for (const { operation, definition: { name, inputSchema, ...definition } } of tools) {
    if (o.readOnly && !definition.annotations.readOnlyHint) continue;
    const handler = handlers[operation];
    server.registerTool(name, { ...definition, inputSchema: advertiseOnly(inputSchema) }, handler);
    registered.set(name, handler);
  }

  // SDK 2.4.0's typed dispatch parses `arguments` with a Zod record before
  // the advertised schema sees it, silently dropping an own __proto__ key.
  // Use its explicit params overload to keep that key for the strict contract
  // parser. The SDK still checks the outer tools/call envelope and result.
  server.server.setRequestHandler('tools/call', {
    params: {
      '~standard': { version: 1, vendor: 'wom', validate: (value) => ({ value }) },
    },
  }, (params) => {
    const { name, arguments: args } = params as { name: string; arguments?: unknown };
    const handler = registered.get(name);
    if (handler === undefined) throw new ProtocolError(ProtocolErrorCode.InvalidParams, JSONRPC_GATE_MESSAGES.unknown_tool);
    if (isObject(args) && malformedArguments.has(args)) {
      return respond(ErrorBody, { error: 'invalid_request', fields: ['body'] }, true);
    }
    return handler(args === undefined ? {} : args);
  });
  return server;
}

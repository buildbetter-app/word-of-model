import { JSONRPC_GATE_MESSAGES as MESSAGES, JSONRPC_UNSUPPORTED_PROTOCOL_VERSION } from '@wom/contract';

export function isRpcId(value: unknown): value is string | number {
  return typeof value === 'string' ? /^[A-Za-z0-9._:-]{1,64}$/.test(value) : Number.isSafeInteger(value);
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export const INTERNAL_RPC_ERROR = { code: -32603, message: 'internal' } as const;

export function fixedSdkError(code: unknown, message?: unknown) {
  switch (code) {
    case -32022: return JSONRPC_UNSUPPORTED_PROTOCOL_VERSION;
    case -32601: return { code, message: MESSAGES.method_not_found };
    case -32602: return { code, message: message === MESSAGES.unknown_tool ? MESSAGES.unknown_tool : MESSAGES.invalid_request };
    case -32700:
    case -32600:
    case -32000:
    case -32001:
    case -32020:
    case -32021: return { code, message: MESSAGES.invalid_request };
    case -32603: return INTERNAL_RPC_ERROR;
  }
}

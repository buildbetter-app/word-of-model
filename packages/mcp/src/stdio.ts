import type { JSONRPCMessage } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { JSONRPC_GATE_MESSAGES as MESSAGES } from '@wom/contract';
import type { Backend } from '@wom/contract';
import { fixedSdkError, INTERNAL_RPC_ERROR, isObject, isRpcId } from './protocol.ts';
import { buildMcpServer, prepareToolArguments } from './tools.ts';

class CheckedStdioTransport extends StdioServerTransport {
  override start(): Promise<void> {
    const receive = this.onmessage;
    this.onmessage = (message) => {
      if ('method' in message) {
        if ('id' in message && !isRpcId(message.id)) {
          void this.#sendError(null, { code: -32600, message: MESSAGES.invalid_request }).catch(() => {});
          return;
        }
        if (message.method === 'tools/call' && isObject(message.params)) prepareToolArguments(message.params);
      }
      receive?.(message);
    };
    return super.start();
  }

  override send(message: JSONRPCMessage): Promise<void> {
    if ('error' in message) {
      const id = isRpcId(message.id) ? message.id : null;
      const error = fixedSdkError(message.error.code, message.error.message) ?? INTERNAL_RPC_ERROR;
      return this.#sendError(id, error);
    }
    return super.send(message);
  }

  #sendError(id: string | number | null, error: { code: number; message: string }): Promise<void> {
    // The SDK's outbound type omits the JSON-RPC error ID null.
    return super.send({ jsonrpc: '2.0', id, error } as JSONRPCMessage);
  }
}

export function serveMcpStdio(backend: Backend, options: { version: string; readOnly: boolean }): { close(): Promise<void> } {
  return serveStdio(() => buildMcpServer(backend, options), { transport: new CheckedStdioTransport() });
}

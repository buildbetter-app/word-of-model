import { Transform } from 'node:stream';
import type { TransformCallback } from 'node:stream';
import type { JSONRPCMessage } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { JSONRPC_GATE_MESSAGES as MESSAGES } from '@wom/contract';
import type { Backend } from '@wom/contract';
import { fixedSdkError, INTERNAL_RPC_ERROR, isObject, isRpcId } from './protocol.ts';
import { buildMcpServer, prepareToolArguments } from './tools.ts';

const MAX_LINE_BYTES = 10 * 1024 * 1024;

class StdioIdGate extends Transform {
  #parts: Buffer[] = [];
  #bytes = 0;
  onInvalidId: () => void = () => {};

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline + 1;
      this.#bytes += end - start;
      if (this.#bytes > MAX_LINE_BYTES) return done(new Error('invalid_request'));
      this.#parts.push(chunk.subarray(start, end));
      start = end;
      if (newline < 0) break;
      const line = Buffer.concat(this.#parts, this.#bytes);
      this.#parts = [];
      this.#bytes = 0;
      let message: unknown;
      try { message = JSON.parse(line.toString('utf8')); } catch { continue; }
      if (isObject(message) && typeof message.method === 'string' && Object.hasOwn(message, 'id') && !isRpcId(message.id)) {
        this.onInvalidId();
      } else {
        this.push(line);
      }
    }
    done();
  }
}

class CheckedStdioTransport extends StdioServerTransport {
  readonly #ingress: StdioIdGate;

  constructor() {
    const ingress = new StdioIdGate();
    super(ingress);
    this.#ingress = ingress;
    ingress.onInvalidId = () => {
      void this.#sendError(null, { code: -32600, message: MESSAGES.invalid_request }).catch(() => {});
    };
    ingress.on('error', () => { void this.close().catch(() => {}); });
  }

  override async start(): Promise<void> {
    const receive = this.onmessage;
    this.onmessage = (message) => {
      if ('method' in message && message.method === 'tools/call' && isObject(message.params)) {
        prepareToolArguments(message.params);
      }
      receive?.(message);
    };
    await super.start();
    process.stdin.pipe(this.#ingress);
  }

  override async close(): Promise<void> {
    process.stdin.unpipe(this.#ingress);
    process.stdin.pause();
    await super.close();
    this.#ingress.destroy();
  }

  override send(message: JSONRPCMessage): Promise<void> {
    if ('error' in message) {
      const id = isRpcId(message.id) ? message.id : null;
      const error = fixedSdkError(message.error.code, message.error.message) ?? INTERNAL_RPC_ERROR;
      return this.#sendError(id, error);
    }
    if ('id' in message && !isRpcId(message.id)) return this.#sendError(null, INTERNAL_RPC_ERROR);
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

// Slice C replaces this foundation stub.

import type { McpServer as SdkMcpServer } from '@modelcontextprotocol/server';
import { WomError } from '@wom/contract';
import type { AuthState, Backend, Caller, McpFetch } from '@wom/contract';

// Slice C completes the implementation behind this SDK type.
export type McpServer = SdkMcpServer;

export function buildMcpServer(backend: Backend, o: { version: string; readOnly: boolean }): McpServer {
  throw new WomError('internal');
}

export function serveMcpStdio(backend: Backend, o: { version: string; readOnly: boolean }): { close(): Promise<void> } {
  throw new WomError('internal');
}

export function createMcpFetch(o: {
  backendFor(ctx: { caller: Caller | null; auth: AuthState }): Backend;
  version: string;
}): McpFetch {
  throw new WomError('internal');
}

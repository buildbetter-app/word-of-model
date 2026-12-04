import assert from 'node:assert/strict';
import { request } from 'node:http';
import { elapsed, WAIT_MS } from './process.ts';
import type { Sandbox } from './process.ts';
import type { Headers, Reply, Wire } from './transcript.ts';

export type HttpOptions = { method?: string; headers?: Headers; json?: unknown; raw?: string; signal?: AbortSignal; beforeRecord?: (reply: Reply) => void };

export function bearer(token: string): Headers { return { authorization: `Bearer ${token}` }; }

export async function http(box: Sandbox, origin: URL, path: string, options: HttpOptions = {}): Promise<Reply> {
  const destination = new URL(path, origin);
  assert.equal(destination.origin, origin.origin, 'Do not follow another origin');
  assert.equal(destination.protocol, 'http:');
  assert.equal(destination.hostname, '127.0.0.1', 'Test traffic must stay on loopback');
  const hasBody = options.raw !== undefined || options.json !== undefined;
  const body = options.raw ?? (options.json === undefined ? '' : JSON.stringify(options.json));
  const headers = {
    ...(options.json !== undefined && { 'content-type': 'application/json' }),
    ...Object.fromEntries(Object.entries(options.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value])),
    ...(hasBody && { 'content-length': String(Buffer.byteLength(body)) }),
  };
  const wire: Wire = { method: options.method ?? 'GET', path, headers, body };
  const start = performance.now();
  const timeout = AbortSignal.timeout(WAIT_MS);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  // node:http permits explicit Host and does not follow redirects.
  const response = await new Promise<Reply>((resolve, reject) => {
    const req = request(destination, { method: wire.method, headers, agent: false, signal }, (reply) => {
      const chunks: Buffer[] = [];
      reply.on('data', (chunk: Buffer) => chunks.push(chunk));
      reply.on('error', reject);
      reply.on('end', () => resolve({
        status: reply.statusCode ?? 0,
        headers: Object.fromEntries(Object.entries(reply.headers).flatMap(([key, value]) =>
          value === undefined ? [] : [[key, Array.isArray(value) ? value.join(', ') : value]])),
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.end(hasBody ? body : undefined);
  });
  options.beforeRecord?.(response);
  box.transcript.record({
    scenario: box.scenario, surface: destination.pathname === '/mcp' ? 'mcp_http' : 'http',
    request: wire, response, status: response.status, ms: elapsed(start),
  });
  return response;
}

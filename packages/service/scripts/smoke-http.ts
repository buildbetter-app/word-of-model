import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ErrorBody, LANDING_CONTENT_TYPE } from '@wom/contract';
import type { ErrorCode } from '@wom/contract';

export const DAY = '2026-01-31';
export const CLOCK = `${DAY}T12:00:00.000Z`;
export const transcript: unknown[] = [];
const entry = fileURLToPath(new URL('./smoke-server.ts', import.meta.url));

export function redact(text: string): string {
  return text.replace(/wom_[0-9a-f]{64}/g, 'wom_***').replace(/inv_[A-Za-z0-9_-]{22}/g, 'inv_***');
}

export function note(scenario: string, message: string, facts?: unknown): void {
  console.log(redact(`${scenario} ${message}${facts === undefined ? '' : ` ${JSON.stringify(facts)}`}`));
  transcript.push({ scenario, step: message, facts });
}

type Wire = { status: number; headers: IncomingHttpHeaders; body: unknown; text: string };
type HttpInput = { token?: string; data?: unknown; raw?: string; chunked?: boolean; headers?: Record<string, string>; html?: boolean };
export type SmokeService = {
  http(method: string, path: string, o?: HttpInput): Promise<Wire>;
  clock(ms: number): Promise<void>;
  aggregationCost(ms: number): Promise<void>;
};

function send(port: number, method: string, path: string, headers: Record<string, string>, body: string | undefined, chunked: boolean): Promise<Wire> {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, method, path, headers }, (response) => {
      response.setEncoding('utf8');
      let text = '';
      response.on('data', (part: string) => { text += part; });
      response.on('error', reject);
      response.on('end', () => {
        try {
          const status = response.statusCode;
          assert.ok(status !== undefined);
          const html = response.headers['content-type'] === LANDING_CONTENT_TYPE;
          resolve({ status, headers: response.headers, body: text === '' || html ? null : JSON.parse(text), text });
        } catch (error) { reject(error); }
      });
    });
    req.setTimeout(10_000, () => req.destroy(new Error('smoke HTTP timeout')));
    req.on('error', reject);
    if (chunked && body !== undefined) {
      const half = Math.floor(body.length / 2);
      req.write(body.slice(0, half));
      req.end(body.slice(half));
    } else req.end(body);
  });
}

export async function withService<T>(scenario: string, db: string, run: (s: SmokeService) => Promise<T>, options: {
  env?: Record<string, string>; now?: string; snapshot?: 'redirect';
} = {}): Promise<T> {
  const child = fork(entry, [db, options.now ?? CLOCK, options.snapshot ?? 'fixture'], {
    env: options.env ?? {}, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  assert.ok(child.stdout && child.stderr);
  const stdout = createInterface({ input: child.stdout });
  const lines: string[] = [];
  let requests = 0;
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (part: string) => { stderr += part; });
  stdout.on('line', (line) => lines.push(line));
  const stopped = once(child, 'close');

  async function configure(request: object, expected: object): Promise<void> {
    const ack = once(child, 'message', { signal: AbortSignal.timeout(5_000) });
    child.send(request);
    const [message] = await ack;
    assert.deepEqual(message, expected);
  }
  try {
    const [first] = await Promise.race([
      once(stdout, 'line', { signal: AbortSignal.timeout(5_000) }),
      stopped.then(() => { throw new Error('service exited before listening'); }),
    ]);
    const event = JSON.parse(first as string) as { event: string; host: string; port: number };
    assert.deepEqual(Object.keys(event), ['event', 'host', 'port']);
    assert.equal(event.event, 'listening');
    assert.equal(event.host, '127.0.0.1');
    assert.ok(Number.isInteger(event.port) && event.port > 0);
    transcript.push({ scenario, surface: 'service', response: event });
    return await run({
      async http(method, path, o = {}) {
        const body = o.raw ?? (o.data === undefined ? undefined : JSON.stringify(o.data));
        const headers = {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(body === undefined || o.chunked ? {} : { 'content-length': String(Buffer.byteLength(body)) }),
          ...(o.token === undefined ? {} : { authorization: `Bearer ${o.token}` }),
          ...o.headers,
        };
        const start = performance.now();
        requests++;
        const response = await send(event.port, method, path, headers, body, o.chunked ?? false);
        transcript.push({
          scenario, surface: 'http', request: { method, path, headers, body: body !== undefined && body.length > 1024 ? { bytes: Buffer.byteLength(body) } : body },
          response: { status: response.status, headers: response.headers, body: response.body },
          status: response.status, ms: Math.round(performance.now() - start),
        });
        assert.equal(response.headers['content-type'], o.html ? LANDING_CONTENT_TYPE : 'application/json; charset=utf-8');
        assert.equal(response.headers['x-content-type-options'], 'nosniff');
        assert.equal(response.headers['wom-contract'], '2');
        assert.equal(response.headers['access-control-allow-origin'], undefined);
        return response;
      },
      clock: ms => configure({ ms }, { clock: ms }),
      aggregationCost: aggregationMs => configure({ aggregationMs }, { aggregationMs }),
    });
  } finally {
    if (child.connected) child.send({ close: true });
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, 5_000).unref();
    try {
      const [code, signal] = await stopped;
      assert.equal(signal, null);
      assert.equal(code, 0, redact(stderr) || 'service process must exit cleanly');
      assert.equal(stderr, '');
      assert.equal(lines.length - 1, requests, 'Expected exactly one service request log line per HTTP request');
      for (const line of lines.slice(1)) {
        const response: unknown = JSON.parse(line);
        assert.ok(typeof response === 'object' && response !== null);
        assert.deepEqual(Object.keys(response), ['t', 'route', 'method', 'status', 'ms', 'reporter_id']);
        assert.doesNotMatch(line, /smoke-marker7|synthetic-dependency-diagnostic|wom_[0-9a-f]{64}|inv_[A-Za-z0-9_-]{22}/);
        transcript.push({ scenario, surface: 'service', response });
      }
    } finally { clearTimeout(timer); }
  }
}

export function error(wire: Wire, status: number, code: ErrorCode): ErrorBody {
  assert.equal(wire.status, status);
  const body = ErrorBody.parse(wire.body);
  assert.equal(body.error, code);
  if (status === 429) assert.equal(wire.headers['retry-after'], String(body.retry_after_s));
  else assert.equal(wire.headers['retry-after'], undefined);
  assert.doesNotMatch(`${wire.text}${JSON.stringify(wire.headers)}`, /smoke-marker7|synthetic-dependency-diagnostic/);
  return body;
}

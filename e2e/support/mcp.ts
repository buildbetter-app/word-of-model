import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { DEFAULT_INHERITED_ENV_VARS, StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import {
  ErrorBody, INPUT_JSON_SCHEMAS, SERVICE_NAME, SERVER_INSTRUCTIONS, TOOLS, TOOLS_LIST_MAX_BYTES, Version,
} from '@wom/contract';
import type { ErrorCode } from '@wom/contract';
import type { ZodType } from '@wom/contract';
import { bearer, http } from './http.ts';
import { Child, childEnv, elapsed, WAIT_MS } from './process.ts';
import type { Env, Persona, Sandbox } from './process.ts';
import type { Reply } from './transcript.ts';

const CLIENT = { name: 'wom-e2e', version: '1.0.0' };
const capture = fileURLToPath(new URL('./capture-stdio.mjs', import.meta.url));
export const REQUEST_OPTIONS = { timeout: WAIT_MS };

type Message = Parameters<StdioClientTransport['send']>[0];
type StdioReply = { message?: unknown; stdout?: string; stderr?: string };

// Preserve wire bytes that the SDK may normalize or strip before onmessage.
class RecordedStdio extends StdioClientTransport {
  private readonly pending = new Map<unknown, { request: Message; start: number }>();
  private readonly stderrChunks: Buffer[] = [];
  private readonly box: Sandbox;
  private readonly argv: string[];
  private readonly stdoutPath: string;
  private offset = 0;
  private recordedClose = false;

  constructor(box: Sandbox, argv: string[], home: string, env: Env) {
    const stdoutPath = join(home, 'stdio-wire.jsonl');
    writeFileSync(stdoutPath, '');
    super({ command: process.execPath, args: ['--import', capture, box.bundle, ...argv], cwd: box.path, stderr: 'pipe', env: {
      // The SDK merges this default list even when an env is passed explicitly.
      ...Object.fromEntries(DEFAULT_INHERITED_ENV_VARS.map((name) => [name, ''])),
      ...childEnv(home, env), E2E_STDOUT_CAPTURE: stdoutPath,
    } });
    this.box = box;
    this.argv = argv;
    this.stdoutPath = stdoutPath;
    this.stderr?.on('data', (chunk: Buffer) => this.stderrChunks.push(chunk));
  }

  override start(): Promise<void> {
    const receive = this.onmessage;
    this.onmessage = (message) => {
      const entry = 'id' in message ? this.pending.get(message.id) : undefined;
      if ('id' in message) this.pending.delete(message.id);
      const raw = readFileSync(this.stdoutPath, 'utf8');
      const end = raw.indexOf('\n', this.offset);
      assert(end >= this.offset, 'SDK received bytes not captured by the harness');
      const stdout = raw.slice(this.offset, end);
      this.offset = end + 1;
      this.write(entry?.request ?? null, { message: JSON.parse(stdout) as unknown, stdout }, entry?.start ?? performance.now());
      receive?.(message);
    };
    const onerror = this.onerror;
    this.onerror = (error) => {
      this.write(null, { stderr: error.message }, performance.now());
      onerror?.(error);
    };
    return super.start();
  }

  override async send(message: Message): Promise<void> {
    const start = performance.now();
    if ('id' in message) this.pending.set(message.id, { request: message, start });
    else this.write(message, {}, start);
    await super.send(message);
  }

  override async close(): Promise<void> {
    await super.close();
    if (!this.recordedClose) {
      this.recordedClose = true;
      const remaining = readFileSync(this.stdoutPath, 'utf8').slice(this.offset);
      this.write(null, { stdout: remaining, stderr: Buffer.concat(this.stderrChunks).toString('utf8') }, performance.now());
    }
  }

  private write(message: unknown, response: StdioReply, start: number): void {
    this.box.transcript.record({
      scenario: this.box.scenario, surface: 'mcp_stdio', request: { argv: this.argv, message }, response, ms: elapsed(start),
    });
  }
}

export async function stdio(box: Sandbox, options: { persona?: Persona; env?: Env; readOnly?: boolean } = {}): Promise<Client> {
  const client = new Client(CLIENT);
  const transport = new RecordedStdio(box, ['mcp', ...(options.readOnly ? ['--read-only'] : [])],
    box.home(options.persona), options.env ?? {});
  box.defer(() => client.close());
  await client.connect(transport, REQUEST_OPTIONS);
  return client;
}

export async function remote(box: Sandbox, origin: URL, options: { modern?: boolean; token?: string } = {}): Promise<Client> {
  const client = new Client(CLIENT, options.modern ? { versionNegotiation: { mode: 'auto' } } : undefined);
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', origin), {
    requestInit: { headers: options.token === undefined ? {} : bearer(options.token), redirect: 'error' },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      assert.equal(url.origin, origin.origin, 'MCP must not contact another origin');
      const response = await http(box, origin, `${url.pathname}${url.search}`, {
        method: request.method,
        headers: Object.fromEntries(request.headers),
        raw: request.body === null ? undefined : await request.text(),
        signal: request.signal,
      });
      assert.notEqual(response.status, 401, 'MCP must not trigger OAuth discovery');
      return new Response(response.body === '' ? null : response.body, { status: response.status, headers: response.headers });
    },
  });
  box.defer(() => client.close());
  await client.connect(transport, REQUEST_OPTIONS);
  assert.equal(client.getProtocolEra(), options.modern ? 'modern' : 'legacy');
  return client;
}

export async function rawStdio(box: Sandbox): Promise<{
  exchange: (message: unknown) => Promise<Record<string, unknown>>;
  notify: (message: unknown) => void;
  close: () => Promise<void>;
}> {
  const argv = ['mcp'];
  const child = new Child(process.execPath, [box.bundle, ...argv], box.path, childEnv(box.home()));
  let nextLine = 0;
  let closed = false;
  const write = (message: unknown, response: StdioReply, start: number) => box.transcript.record({
    scenario: box.scenario, surface: 'mcp_stdio', request: { argv, message }, response, ms: elapsed(start),
  });
  const close = async () => {
    if (closed) return;
    closed = true;
    child.proc.stdin.end();
    const response = await child.stop();
    const remaining = response.stdout.split('\n').slice(nextLine).join('\n');
    write(null, { stdout: remaining, stderr: response.stderr }, performance.now());
    assert.equal(remaining, '', 'Unexpected stdio bytes');
  };
  box.defer(close);
  return {
    async exchange(message) {
      const start = performance.now();
      child.proc.stdin.write(`${JSON.stringify(message)}\n`);
      const line = await child.line(nextLine++);
      let reply: unknown;
      try { reply = JSON.parse(line) as unknown; }
      finally { write(message, { message: reply, stdout: line }, start); }
      return object(reply);
    },
    notify(message) {
      child.proc.stdin.write(`${JSON.stringify(message)}\n`);
      write(message, {}, performance.now());
    },
    close,
  };
}

export function object(value: unknown): Record<string, unknown> {
  assert(value && typeof value === 'object' && !Array.isArray(value), 'Expected an object');
  return value as Record<string, unknown>;
}

export function parseMcpWire(reply: Reply): Record<string, unknown> {
  if (reply.headers['content-type']?.startsWith('text/event-stream')) {
    const match = /^event: message\r?\ndata: ([^\r\n]+)\r?\n\r?\n$/.exec(reply.body);
    assert(match?.[1], 'Expected a single fresh SSE message');
    return object(JSON.parse(match[1]));
  }
  assert.match(reply.headers['content-type'] ?? '', /^application\/json\b/);
  return object(JSON.parse(reply.body));
}

export function assertToolList(value: unknown, readOnly = false): void {
  const result = object(value);
  const tools = readOnly ? TOOLS.slice(0, 3) : TOOLS;
  assert(Array.isArray(result.tools));
  assert.deepEqual(result.tools, tools.map(({ name, title, description, annotations, operation }) => ({
    name, title, description, annotations, inputSchema: INPUT_JSON_SCHEMAS[operation],
  })));
  assert(Buffer.byteLength(JSON.stringify(value)) <= TOOLS_LIST_MAX_BYTES, 'tools/list exceeds the byte budget');
}

export function assertServerInfo(client: Client): void {
  assert.equal(client.getInstructions(), SERVER_INSTRUCTIONS);
  const info = client.getServerVersion();
  assert.equal(info?.name, SERVICE_NAME);
  Version.parse(info?.version);
}

export function toolOutput<T>(result: unknown, schema: ZodType<T>, error?: ErrorCode): T {
  const value = object(result);
  assert.equal(value.isError, error === undefined ? undefined : true);
  assert(Array.isArray(value.content) && value.content.length === 1, 'Expected one tool text block');
  const content = object(value.content[0]);
  assert.deepEqual(Object.keys(content).sort(), ['text', 'type']);
  assert.equal(content.type, 'text');
  assert(typeof content.text === 'string');
  assert.deepEqual(JSON.parse(content.text), value.structuredContent);
  const parsed = schema.parse(value.structuredContent);
  if (error) assert.equal(ErrorBody.parse(parsed).error, error);
  return parsed;
}

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMcpWire } from './mcp.ts';
import { CANARY, SAFE_CANARY } from './stubs.ts';
import type { SavedStep, Transcript } from './transcript.ts';

const PREFIX = CANARY.split(' ')[0]!;
const PROTOCOL_VERSION_META = 'io.modelcontextprotocol/protocolVersion';

type RecordValue = Record<string, unknown>;
export const maybeObject = (value: unknown): RecordValue | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined;
export const maybeJson = (text: string): unknown => {
  try { return JSON.parse(text) as unknown; } catch { return undefined; }
};

/** The three named stdio protocol exceptions, not an exemption for tool results or the entire error. */
export function stdioException(request: RecordValue | undefined, rpc: RecordValue, path: string, value: string): boolean {
  if (!request || rpc.id !== request.id) return false;
  const params = maybeObject(request.params);
  const error = maybeObject(rpc.error);
  if (request.method === 'tools/call' && (params?.name === CANARY || params?.name === SAFE_CANARY)) {
    return path === 'error.message' && error?.code === -32602 && value === `Tool ${params.name} not found`;
  }
  if (request.method === CANARY || request.method === SAFE_CANARY) {
    return path === 'error.message' && error?.code === -32601 &&
      (value === 'Method not found' || value === `Method ${request.method} not found`);
  }
  const version = maybeObject(params?._meta)?.[PROTOCOL_VERSION_META] ?? params?.protocolVersion;
  return (request.method === 'initialize' || request.method === 'server/discover') && typeof version === 'string' &&
    error?.code === -32022 && (
      (path === 'error.message' && value === `Unsupported protocol version: ${version}`) ||
      (path === 'error.data.requested' && value === version)
    );
}

export function noMarker(text: string | Buffer, label: string): void {
  for (const marker of [PREFIX, SAFE_CANARY]) assert(!text.includes(marker), `Canary reached ${label}`);
}

function scanJson(value: unknown, label: string, allow: (path: string, value: string) => boolean, path = ''): void {
  if (typeof value === 'string') {
    if (!allow(path, value)) noMarker(value, `${label} value`);
  } else if (Array.isArray(value)) {
    value.forEach((item, idx) => scanJson(item, label, allow, `${path}.${idx}`));
  } else if (maybeObject(value)) {
    for (const [key, item] of Object.entries(value as RecordValue)) {
      noMarker(key, `${label} key`);
      const location = path === '' ? key : `${path}.${key}`;
      scanJson(item, label, allow, location);
    }
  }
}

function scanStep(step: SavedStep): void {
  const label = `step ${step.seq} ${step.surface}`;
  const noExceptions = () => false;
  if (step.surface === 'mcp_stdio') {
    noMarker(step.response.stderr ?? '', label);
    const rpc = maybeObject(step.response.message);
    if (rpc === undefined) {
      noMarker(step.response.stdout ?? '', label);
      scanJson(step.response.message, label, noExceptions);
      return;
    }
    const request = maybeObject(step.request.message);
    scanJson(rpc, label, (path, value) => stdioException(request, rpc, path, value));
    if (step.response.stdout !== undefined) {
      // The raw line must not smuggle a second copy in a duplicate key.
      const error = maybeObject(rpc.error);
      const message = error?.message;
      for (const marker of [PREFIX, SAFE_CANARY]) {
        const expected: number = typeof message === 'string' && stdioException(request, rpc, 'error.message', message)
          ? message.split(marker).length - 1 : 0;
        assert.equal(step.response.stdout.split(marker).length - 1, expected, `Canary reached raw ${label} bytes`);
      }
    }
  } else if (step.surface === 'http' || step.surface === 'mcp_http') {
    scanJson(step.response.headers, label, noExceptions);
    const triedId = maybeObject(maybeJson(step.request.body))?.id;
    if (step.surface === 'mcp_http' && triedId === SAFE_CANARY && step.request.method === 'POST') {
      const rpc = parseMcpWire(step.response);
      assert.equal(rpc.id, triedId);
      scanJson(rpc, label, (path, value) => path === 'id' && value === SAFE_CANARY);
      assert(!step.response.body.includes(PREFIX), `Canary reached raw ${label} bytes`);
      assert.equal(step.response.body.split(SAFE_CANARY).length - 1, 1, `Expected exactly the echoed id at ${label}`);
    } else {
      noMarker(step.response.body, label);
      const value = step.response.headers['content-type']?.startsWith('text/event-stream')
        ? parseMcpWire(step.response) : maybeJson(step.response.body);
      scanJson(value, label, noExceptions);
    }
  } else {
    for (const text of [step.response.stdout, step.response.stderr]) {
      noMarker(text, label);
      scanJson(maybeJson(text), label, noExceptions);
    }
  }
}

export function assertCanaries(transcript: Transcript, scenario: 'E10' | 'E11', dbPaths: string[] = []): void {
  const steps = transcript.readSteps().filter((step) => step.scenario === scenario);
  assert(steps.length, 'Canary proof requires saved traffic');
  for (const step of steps) scanStep(step);
  noMarker(readFileSync(join(transcript.dir, 'service.log')), 'saved service log');
  for (const db of dbPaths) noMarker(readFileSync(db), 'saved SQLite file or WAL');
}

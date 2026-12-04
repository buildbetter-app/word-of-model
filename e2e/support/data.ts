import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ErrorBody, EXIT_CODE, HTTP_STATUS, InviteCode, Registered, ReporterId, ReporterToken, ReviewsOutput, SubmitOutput,
  REVIEWS_RESPONSE_MAX_BYTES,
} from '@wom/contract';
import type { ErrorCode, ReviewInput } from '@wom/contract';
import type { ZodType } from '@wom/contract';
import { bearer, http } from './http.ts';
import { object } from './mcp.ts';
import { cli } from './process.ts';
import type { Persona, Sandbox, ServiceProcess } from './process.ts';
import type { CliReply, Reply } from './transcript.ts';

type Schema<T> = ZodType<T>;
export const MODEL = 'alpha/one-1';
export const HARNESS = 'h-one';
const TARGET = { model_id: MODEL, harness_id: HARNESS, effort: 'high', task_type: 'fix_bug', task_size: 's' } as const;
export const FULL: ReviewInput = {
  ...TARGET, finished: 'full', checks: ['tests_run'], first_pass: true, review_rounds: 0, retries: 0, redone_by_other: false,
  merge_state: 'merged', failure_modes: [],
};
export const NONE: ReviewInput = {
  ...TARGET, finished: 'none', checks: [], first_pass: null, review_rounds: 0, retries: 1, redone_by_other: true,
  merge_state: 'rejected', failure_modes: ['incomplete'],
};
export const INFRA: ReviewInput = {
  ...TARGET, finished: 'none', checks: [], first_pass: null, review_rounds: 0, retries: 0, redone_by_other: false,
  merge_state: 'not_applicable', failure_modes: ['harness_failure'],
};
export const FULL_FLAGS = [
  '--model', MODEL, '--harness', HARNESS, '--effort', 'high', '--task-type', 'fix_bug', '--task-size', 's',
  '--finished', 'full', '--checks', 'tests_run', '--first-pass', 'true', '--merge-state', 'merged',
] as const;

export function cliValue(result: CliReply, exit = 0): unknown {
  assert.equal(result.stderr, '', 'Unexpected CLI stderr');
  assert.equal(result.exit_code, exit);
  return JSON.parse(result.stdout) as unknown;
}

export function cliOK<T>(result: CliReply, schema: Schema<T>, exit = 0): T {
  return schema.parse(cliValue(result, exit));
}

export function cliError(result: CliReply, code: ErrorCode): ErrorBody {
  assert.equal(result.stdout, '');
  assert.equal(result.exit_code, EXIT_CODE[code]);
  const error = ErrorBody.parse(JSON.parse(result.stderr));
  assert.equal(error.error, code);
  return error;
}

export function httpValue<T>(result: Reply, status: number, schema: Schema<T>): T {
  assert.equal(result.status, status);
  assert.equal(result.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(result.headers['x-content-type-options'], 'nosniff');
  assert.equal(result.headers['wom-contract'], '1');
  return schema.parse(JSON.parse(result.body));
}

export function httpError(result: Reply, code: ErrorCode): ErrorBody {
  const status = HTTP_STATUS[code];
  assert.notEqual(status, null);
  const error = httpValue(result, status as number, ErrorBody);
  assert.equal(error.error, code);
  if (error.error === 'rate_limited') assert.equal(result.headers['retry-after'], String(error.retry_after_s));
  return error;
}

export function configured(box: Sandbox, url: string): Persona {
  const home = box.home();
  const dir = join(home, '.config', 'wom');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, 'config.json'), `${JSON.stringify({ url })}\n`, { mode: 0o600 });
  return { home };
}

export function credentialsPath(persona: Persona): string {
  assert(persona.home);
  return join(persona.home, '.config', 'wom', 'credentials.json');
}

export function credentials(persona: Persona, origin: URL): { reporter_id: string; token: string } {
  const path = credentialsPath(persona);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(join(path, '..')).mode & 0o777, 0o700);
  const stored = object(JSON.parse(readFileSync(path, 'utf8')));
  const entry = object(stored[origin.origin]);
  assert.deepEqual(Object.keys(entry).sort(), ['reporter_id', 'token']);
  return { reporter_id: ReporterId.parse(entry.reporter_id), token: ReporterToken.parse(entry.token) };
}

export async function registerCli(box: Sandbox, server: ServiceProcess, invite?: string): Promise<{
  persona: Persona; registered: Registered;
}> {
  const persona = configured(box, server.origin.origin);
  const response = await cli(box, ['register', ...(invite ? ['--invite', invite] : [])], { persona });
  const output = object(cliValue(response));
  assert(!Object.hasOwn(output, 'token'), 'register must never print a token');
  const stored = credentials(persona, server.origin);
  box.transcript.redactSecret(stored.token);
  assert.equal(output.reporter_id, stored.reporter_id);
  const registered = Registered.parse({ ...output, token: stored.token });
  assert.equal(registered.identity, invite ? 'invite' : 'anonymous');
  assert.equal(registered.stratum, invite ? 'trusted' : 'anonymous');
  return { persona, registered };
}

export async function registerHttp(box: Sandbox, server: ServiceProcess): Promise<Registered> {
  const response = await http(box, server.origin, '/v1/reporters', {
    method: 'POST', json: {},
    beforeRecord: reply => {
      if (reply.status === 201) box.transcript.redactSecret(httpValue(reply, 201, Registered).token);
    },
  });
  assert.equal(response.headers['cache-control'], 'no-store');
  return httpValue(response, 201, Registered);
}

export const admin = (box: Sandbox, db: string, ...argv: string[]) => cli(box, ['admin', '--db', db, ...argv]);

export async function invite(box: Sandbox, server: ServiceProcess, group: string, uses: number): Promise<string> {
  const value = object(cliValue(await cli(box, ['admin', '--db', server.db, 'invite', 'create', '--group', group, '--uses', String(uses)], {
    beforeRecord: reply => {
      if (reply.exit_code === 0) box.transcript.redactSecret(InviteCode.parse(object(cliValue(reply)).invite_code));
    },
  })));
  const code = InviteCode.parse(value.invite_code);
  assert.deepEqual(value, { invite_code: code, group, uses });
  return code;
}

export async function readReviews(box: Sandbox, server: ServiceProcess, path: string, token?: string): Promise<ReviewsOutput> {
  const reply = await http(box, server.origin, path, { headers: token ? bearer(token) : undefined });
  assert(Buffer.byteLength(reply.body) <= REVIEWS_RESPONSE_MAX_BYTES);
  if (token) assert.equal(reply.headers['cache-control'], 'no-store');
  return httpValue(reply, 200, ReviewsOutput);
}

export async function postReview(box: Sandbox, server: ServiceProcess, token: string, input: ReviewInput): Promise<SubmitOutput> {
  const reply = await http(box, server.origin, '/v1/reviews', { method: 'POST', headers: bearer(token), json: input });
  assert.equal(reply.headers['cache-control'], 'no-store');
  return httpValue(reply, input.review_id ? 200 : 201, SubmitOutput);
}

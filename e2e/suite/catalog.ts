import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BenchmarksOutput, ErrorBody, Health, LookupOutput, Snapshot, StatusOutput, TOOL_NAMES, VOCAB, VocabOutput,
} from '@wom/contract';
import { LANDING_CONTENT_TYPE, landingContentSecurityPolicy, renderLandingPage } from '@wom/contract';
import { FIXTURE_SNAPSHOT } from '@wom/contract/fixtures';
import { cliError, cliOK, cliValue, REVIEW, SUBMIT_STDIN, httpValue, MODEL, readReviews } from '../support/data.ts';
import { http } from '../support/http.ts';
import { assertServerInfo, assertToolList, object, REQUEST_OPTIONS, stdio, toolOutput } from '../support/mcp.ts';
import { cli, service } from '../support/process.ts';
import type { Sandbox } from '../support/process.ts';
import { ROOT } from '../support/transcript.ts';

const benchmarkFlags = ['benchmarks', '--model', MODEL];
const reviewsPath = `/v1/reviews?model=${encodeURIComponent(MODEL)}`;
const preload = fileURLToPath(new URL('../support/no-network.mjs', import.meta.url));

const hits = (value: LookupOutput) => value.matches.map((match) => [
  match.kind === 'model' ? match.model.id : match.harness.id, match.matched_by,
]);

export async function e1(box: Sandbox): Promise<void> {
  const attempts = join(box.path, 'network-attempts');
  writeFileSync(attempts, '');
  const run = (...argv: string[]) => cli(box, argv, { preload, env: { E2E_NETWORK_LOG: attempts } });
  for (const [query, id, by] of [
    ['one-1', MODEL, 'normalized'], ['alpha/one-1-20250101', MODEL, 'alias'],
    ['beta/two-0', 'beta/two-1', 'redirect'], ['hone', 'h-one', 'alias'],
  ]) {
    assert(query);
    const result = cliOK(await run('lookup', query), LookupOutput);
    assert.equal(result.status, 'resolved');
    assert.deepEqual(hits(result), [[id, by]]);
  }
  for (const [flags, expected] of [
    [['--kind', 'model'], [[MODEL, 'partial'], ['alpha/one-2', 'partial']]],
    [[], [[MODEL, 'partial'], ['alpha/one-2', 'partial'], ['h-one', 'partial']]],
  ] as const) {
    const result = cliOK(await run('lookup', 'one', ...flags), LookupOutput);
    assert.equal(result.status, 'ambiguous');
    assert.deepEqual(hits(result), expected);
  }
  const absent = cliOK(await run('lookup', 'zzz'), LookupOutput, 6);
  assert.equal(absent.status, 'not_found');
  assert.deepEqual(absent.matches, []);
  const benchmarks = cliOK(await run(...benchmarkFlags), BenchmarksOutput);
  assert.deepEqual(benchmarks.results.map((result) => [result.benchmark_version, result.score, result.rank, result.of]), [
    ['1.0.0', 60, 2, 3], ['0.9.0', 55, 1, 1],
  ]);
  assert.deepEqual(benchmarks.link_outs.map((result) => result.benchmark), ['bench-b']);
  assert.deepEqual(cliOK(await run('vocab'), VocabOutput), VOCAB);
  const status = object(cliValue(await run('status')));
  assert.equal(status.url_configured, false);
  assert.equal(status.token_stored, false);
  assert.equal(status.service, null);
  assert.equal(status.catalog_version, FIXTURE_SNAPSHOT.catalog_version);
  assert.deepEqual(cliValue(await run('config', 'show')), { contract: 2, url: null, url_source: 'none' });
  cliError(await run('reviews', '--model', MODEL), 'service_not_configured');
  cliError(await cli(box, [...SUBMIT_STDIN], { preload, env: { E2E_NETWORK_LOG: attempts }, stdin: JSON.stringify(REVIEW) }), 'service_not_configured');
  assert.equal(readFileSync(attempts, 'utf8'), '', 'Offline commands must not attempt networking');
}

export async function e2(box: Sandbox): Promise<void> {
  const client = await stdio(box);
  assertServerInfo(client);
  assertToolList(await client.listTools(undefined, REQUEST_OPTIONS));
  const readOnly = await stdio(box, { readOnly: true });
  assertToolList(await readOnly.listTools(undefined, REQUEST_OPTIONS), true);
  await readOnly.close();
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args }, REQUEST_OPTIONS);
  assert.deepEqual(toolOutput(await call(TOOL_NAMES[0]!, { query: 'one-1' }), LookupOutput),
    cliOK(await cli(box, ['lookup', 'one-1']), LookupOutput));
  assert.deepEqual(toolOutput(await call(TOOL_NAMES[1]!, { model: MODEL }), BenchmarksOutput),
    cliOK(await cli(box, benchmarkFlags), BenchmarksOutput));
  assert.deepEqual(toolOutput(await call(TOOL_NAMES[2]!, { model: MODEL }), ErrorBody, 'service_not_configured'),
    { error: 'service_not_configured' });
  assert.deepEqual(toolOutput(await call(TOOL_NAMES[3]!, REVIEW), ErrorBody, 'service_not_configured'),
    { error: 'service_not_configured' });
  await client.close();
}

export async function e3(box: Sandbox): Promise<void> {
  const server = await service(box);
  assert.deepEqual(httpValue(await http(box, server.origin, '/healthz'), 200, Health), { ok: true });
  const status = httpValue(await http(box, server.origin, '/v1/status'), 200, StatusOutput);
  for (const path of ['/', '/?ref=synthetic']) {
    const page = await http(box, server.origin, path);
    assert.equal(page.status, 200);
    assert.equal(page.headers['content-type'], LANDING_CONTENT_TYPE);
    assert.equal(page.body, renderLandingPage(null));
    const style = /<style>([^<]*)<\/style>/.exec(page.body)?.[1] ?? '';
    assert.equal(page.headers['content-security-policy'],
      landingContentSecurityPolicy(createHash('sha256').update(style).digest('base64')));
  }
  assert.deepEqual([status.registration, status.identity_modes], ['open', ['anonymous', 'invite']]);
  for (const path of ['/v1/snapshot', '/v1/vocab']) {
    const reply = await http(box, server.origin, path);
    assert.equal(reply.headers['cache-control'], 'public, max-age=3600');
    assert.match(reply.headers.etag ?? '', /^"[0-9a-f]{64}"$/);
    if (path.endsWith('snapshot')) assert.deepEqual(httpValue(reply, 200, Snapshot), FIXTURE_SNAPSHOT);
    else assert.deepEqual(httpValue(reply, 200, VocabOutput), VOCAB);
  }
  const result = await readReviews(box, server, reviewsPath);
  assert.equal(result.scope, 'all');
  const { reviews, reporters, invited_groups, overall, newest_review_month } = result.summary;
  assert.deepEqual([reviews, reporters, invited_groups, overall, newest_review_month], [0, 0, 0, null, null]);
  assert.deepEqual(result.by_reviewer_model, []);
  assert.deepEqual(result.reviews, []);
  assert.equal(result.next_offset, null);
}

export function realSnapshot(): Snapshot {
  return Snapshot.parse(JSON.parse(readFileSync(join(ROOT, 'catalog', 'snapshot.json'), 'utf8')));
}

export async function e14(box: Sandbox): Promise<void> {
  const snapshot = realSnapshot();
  const first = snapshot.models[0];
  assert(first, 'Real snapshot must contain models');
  const lookup = cliOK(await cli(box, ['lookup', first.id]), LookupOutput);
  assert.equal(lookup.status, 'resolved');
  assert.deepEqual(hits(lookup), [[first.id, 'id']]);
  for (const [alias, dated] of [
    ['anthropic/claude-haiku-4-5', 'anthropic/claude-haiku-4-5-20251001'],
    ['anthropic/claude-opus-4-5', 'anthropic/claude-opus-4-5-20251101'],
    ['openai/gpt-4o', 'openai/gpt-4o-2024-08-06'],
  ]) assert.deepEqual(hits(cliOK(await cli(box, ['lookup', alias!]), LookupOutput)), [[dated, 'alias']]);
  for (const version of ['1.2', '1.3']) {
    const id = `meta/muse-spark-${version}-contributor`;
    const result = cliOK(await cli(box, ['lookup', id]), LookupOutput);
    assert.deepEqual(hits(result), [[id, 'id']]);
    const match = result.matches[0];
    assert(match?.kind === 'model');
    assert.equal(match.model.usd_per_mtok.input, 0.1);
    assert.equal(match.model.usd_per_mtok.output, 0.2);
    if (version === '1.3') assert(!match.model.efforts.includes('max'));
    assert.equal(match.benchmark_results, 0);
  }
  for (const id of ['factory-droid', 'goose', 'kimi-code', 'qwen-code']) {
    assert.deepEqual(hits(cliOK(await cli(box, ['lookup', id, '--kind', 'harness']), LookupOutput)), [[id, 'id']]);
  }
  const benchmarks = cliOK(await cli(box, ['benchmarks', '--benchmark', 'terminal-bench']), BenchmarksOutput);
  assert(benchmarks.results.length > 0);
  assert(benchmarks.results.every((row) => row.benchmark === 'terminal-bench'));
  const server = await service(box);
  assert.deepEqual(httpValue(await http(box, server.origin, '/v1/snapshot'), 200, Snapshot), snapshot);
}

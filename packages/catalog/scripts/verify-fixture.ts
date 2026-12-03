import assert from 'node:assert/strict';
import { BenchmarksInput, LookupInput } from '@wom/contract';
import { createCannedBackend, FIXTURE_SNAPSHOT } from '@wom/contract/fixtures';
import { createCatalog, parseSnapshot } from '../src/index.ts';

const catalog = createCatalog(parseSnapshot(FIXTURE_SNAPSHOT));
const canned = createCannedBackend();
const matches = (query: string, kind?: 'model' | 'harness', limit?: number) => {
  const result = catalog.lookup(LookupInput.parse({ query, kind, limit }));
  return { status: result.status, truncated: result.truncated, matches: result.matches.map(match =>
    [match.kind, match.kind === 'model' ? match.model.id : match.harness.id, match.matched_by]) };
};
const e1 = {
  normalized: matches('one-1'),
  alias: matches('alpha/one-1-20250101'),
  redirect: matches('beta/two-0'),
  harnessAlias: matches('hone'),
  ambiguousModel: matches('one', 'model'),
  ambiguousAll: matches('one'),
  missing: matches('zzz'),
};
assert.deepEqual(e1, {
  normalized: { status: 'resolved', truncated: false, matches: [['model', 'alpha/one-1', 'normalized']] },
  alias: { status: 'resolved', truncated: false, matches: [['model', 'alpha/one-1', 'alias']] },
  redirect: { status: 'resolved', truncated: false, matches: [['model', 'beta/two-1', 'redirect']] },
  harnessAlias: { status: 'resolved', truncated: false, matches: [['harness', 'h-one', 'alias']] },
  ambiguousModel: { status: 'ambiguous', truncated: false, matches: [
    ['model', 'alpha/one-1', 'partial'], ['model', 'alpha/one-2', 'partial'],
  ] },
  ambiguousAll: { status: 'ambiguous', truncated: false, matches: [
    ['model', 'alpha/one-1', 'partial'], ['model', 'alpha/one-2', 'partial'], ['harness', 'h-one', 'partial'],
  ] },
  missing: { status: 'not_found', truncated: false, matches: [] },
});
const lookup = LookupInput.parse({ query: 'one-1' });
assert.deepEqual(catalog.lookup(lookup), await canned.lookup(lookup));
assert.deepEqual(matches(' TWO-1 '), { status: 'resolved', truncated: false, matches: [['model', 'beta/two-1', 'normalized']] });
assert.deepEqual(matches('---'), { status: 'not_found', truncated: false, matches: [] });
assert.deepEqual(matches('two-0'), { status: 'not_found', truncated: false, matches: [] });
assert.deepEqual(matches('two', 'model'), { status: 'ambiguous', truncated: false, matches: [['model', 'beta/two-1', 'partial']] });
assert.deepEqual(matches('one', undefined, 1), { status: 'ambiguous', truncated: true, matches: [['model', 'alpha/one-1', 'partial']] });
assert.equal(catalog.resolveModel('beta/two-0'), 'beta/two-1');
assert.equal(catalog.resolveModel(' BETA/two-0 '), null);
assert.equal(catalog.resolveHarness('hone'), 'h-one');
assert.equal(catalog.resolveHarness('Hone'), null);

const input = BenchmarksInput.parse({ model: 'alpha/one-1' });
const benchmarks = catalog.getBenchmarks(input);
assert.deepEqual(benchmarks, await canned.getBenchmarks(input));
assert.deepEqual(benchmarks.results.map(row => [row.benchmark_version, row.score, row.rank, row.of]), [
  ['1.0.0', 60, 2, 3], ['0.9.0', 55, 1, 1],
]);
assert.deepEqual(benchmarks.link_outs.map(row => row.benchmark), ['bench-b']);
const filtered = catalog.getBenchmarks(BenchmarksInput.parse({ benchmark: 'bench-a', harness: 'hone', limit: 1 }));
assert.equal(filtered.truncated, true);
assert.deepEqual(filtered.results.map(row => [row.model, row.rank, row.of]), [['alpha/one-2', 1, 3]]);
const linked = catalog.getBenchmarks(BenchmarksInput.parse({ benchmark: 'bench-b' }));
assert.deepEqual(linked.results, []);
assert.deepEqual(linked.sources, []);
assert.deepEqual(linked.link_outs, benchmarks.link_outs);
assert.throws(() => catalog.getBenchmarks(BenchmarksInput.parse({ benchmark: 'unknown' })), { code: 'unknown_benchmark' });

const numeric = structuredClone(FIXTURE_SNAPSHOT);
for (const row of numeric.results) row.benchmark_version = row.benchmark_version === '1.0.0' ? '2.9.0' : '2.10.0';
assert.deepEqual(createCatalog(numeric).getBenchmarks(input).results.map(row => row.benchmark_version), ['2.10.0', '2.9.0']);
process.stdout.write(`${JSON.stringify({ e1, benchmarks, checked: true })}\n`);

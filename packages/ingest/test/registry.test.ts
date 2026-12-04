import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSnapshot } from '@wom/catalog';
import type { Snapshot } from '@wom/contract';
import { checkSnapshotRegistry, publishedHarnesses, validateRegistry, checkAppendOnly, extendsRegistry } from '../src/registry.ts';
import { MARKER, SENTENCE_ID, prior, registryInput } from './fixtures.ts';

const fails = (input: unknown, code: string) => assert.throws(() => validateRegistry(input), { code });

test('R1 — registry envelopes and lab/provider identities are strict', () => {
  const valid = registryInput();
  fails({ ...valid, lab_names: [] }, 'registry_shape');
  fails({ ...valid, labs: [{ id: 'alpha', models_dev_provider: MARKER }] }, 'registry_shape');
  for (const labs of [
    [{ id: 'alpha', models_dev_provider: 'alpha' }, { id: 'alpha', models_dev_provider: 'beta' }],
    [{ id: 'alpha', models_dev_provider: 'alpha' }, { id: 'beta', models_dev_provider: 'alpha' }],
  ]) fails({ ...valid, labs }, 'registry_identity');
});

test('R2 — sentence-shaped model id fails structural lint', () => {
  assert.match(SENTENCE_ID, /^[a-z0-9]+\/[a-z0-9]+([._-][a-z0-9]+)*$/);
  fails({ ...registryInput(), models: [{ id: SENTENCE_ID, aliases: [] }] }, 'registry_model_slug');
});

test('R3 — reject order, collision and lab violations for model ids and aliases', () => {
  const valid = registryInput();
  const rest = valid.models.slice(1);
  for (const models of [
    [...valid.models].reverse(),
    [{ id: 'alpha/one-1', aliases: ['alpha/one-2'] }, ...rest],
    [{ id: 'alpha/one-1', aliases: ['beta/one-1'] }, ...rest],
    [...valid.models, { id: 'gamma/one-1', aliases: [] }],
    [{ id: 'alpha/one-1', aliases: ['alpha/one-9', 'alpha/one-8'] }, ...rest],
    [{ id: 'alpha/one-1', aliases: ['alpha/one-9', 'alpha/one-9'] }, ...rest],
  ]) fails({ ...valid, models }, 'registry_identity');
});

test('R4 — a redirect source is unclaimed and its destination is a current id', () => {
  const valid = registryInput();
  for (const redirects of [
    [{ from: 'alpha/one-1', to: 'beta/two-1' }],
    [{ from: 'alpha/one-1-20250101', to: 'beta/two-1' }],
    [...valid.redirects, { from: 'beta/two-3', to: 'beta/two-0' }],
    [{ from: 'beta/two-3', to: 'beta/two-3' }],
  ]) fails({ ...valid, redirects }, 'registry_redirect');
});

test('R5 — model ids and aliases survive as identities or redirects; redirects stay', () => {
  const before = registryInput();
  const after = registryInput();
  after.models[0]!.aliases = [];
  after.models = after.models.filter(({ id }) => id !== 'alpha/one-2');
  after['source-aliases']['terminal-bench'] = {};
  assert.throws(() => checkAppendOnly(validateRegistry(before), validateRegistry(after)), { code: 'registry_append_only' });
  after.redirects.push(
    { from: 'alpha/one-1-20250101', to: 'alpha/one-1' },
    { from: 'alpha/one-2', to: 'alpha/one-1' },
  );
  checkAppendOnly(validateRegistry(before), validateRegistry(after));
  after.redirects = after.redirects.filter(({ from }) => from !== 'beta/two-0');
  assert.throws(() => checkAppendOnly(validateRegistry(before), validateRegistry(after)), { code: 'registry_append_only' });
});

test('R6 — invalid harness identity fails; an unverified row is never published', () => {
  const valid = registryInput();
  for (const patch of [
    { id: 'h-one', aliases: ['h-two'] }, { id: 'h-one', vendor: 'missing' },
    { id: 'h-one', verified_on: '2026-02-31' }, { id: 'other', kind: 'cli' },
    { id: 'other', verified_on: null },
  ]) fails({ ...valid, harnesses: valid.harnesses.map(row => row.id === patch.id ? { ...row, ...patch } : row) }, 'registry_harness');
  valid.harnesses.find(row => row.id === 'h-one')!.verified_on = null;
  assert.deepEqual(publishedHarnesses(validateRegistry(valid)).map(row => row.id), ['direct-api', 'h-two', 'other']);
});

test('R7 — benchmark shape, listed URL, uniqueness and availability agree', () => {
  const valid = registryInput();
  const row = valid.benchmarks[0]!;
  for (const invalid of [
    { ...row, url: 'https://unlisted.example/' }, { ...row, source: 'terminal-bench' },
    { ...row, link_out_reason: null }, { ...row, availability: 'included' },
  ]) fails({ ...valid, benchmarks: [invalid] }, 'registry_benchmark');
  fails({ ...valid, benchmarks: [row, row] }, 'registry_benchmark');
});

test('R8 — source alias keys are bounded and target current ids only', () => {
  const valid = registryInput();
  for (const entries of [
    { [MARKER]: 'alpha/one-1' }, JSON.parse('{"__proto__":"alpha/one-1"}'),
    { constructor: 'alpha/one-1' }, { prototype: 'alpha/one-1' },
    { 'router/alpha/one-1': 'alpha/one-1-20250101' }, { 'router/beta/two-0': 'beta/two-0' },
    { 'router/gamma/one-1': 'gamma/one-1' },
  ]) fails({ ...valid, 'source-aliases': { 'terminal-bench': entries } }, 'registry_source_alias');
});

const revision = '0'.repeat(40);

test('R9 — schema and field-aware registry guard reject text and unapproved identifiers', () => {
  // Use the fixture benchmark id here, as the fixture itself names `bench-a`.
  const registry = validateRegistry({ ...registryInput(), benchmarks: prior().benchmarks });
  checkSnapshotRegistry(prior(), registry, revision);
  const poisoned = prior();
  poisoned.models[0]!.aliases = ['alpha/2026-01-01'];
  assert.throws(() => checkSnapshotRegistry(poisoned, registry, revision), { code: 'snapshot_registry' });
  assert.throws(() => checkSnapshotRegistry({ ...prior(), models: [{ ...prior().models[0], display_name: MARKER }] }, registry, revision),
    { code: 'snapshot_schema' });
});

test('R10 — reject wrong alias owner, wrong redirect target, and an unverified harness', () => {
  const input = { ...registryInput(), benchmarks: prior().benchmarks };
  const registry = validateRegistry(input);
  const alias = prior();
  alias.models[1]!.aliases = alias.models[0]!.aliases;
  alias.models[0]!.aliases = [];
  assert.throws(() => checkSnapshotRegistry(alias, registry, revision), { code: 'snapshot_registry' });
  const redirect = prior();
  redirect.redirects[0]!.to = 'alpha/one-1';
  assert.throws(() => checkSnapshotRegistry(redirect, registry, revision), { code: 'snapshot_registry' });
  input.harnesses.find(({ id }) => id === 'h-one')!.verified_on = null;
  assert.throws(() => checkSnapshotRegistry(prior(), validateRegistry(input), revision), { code: 'snapshot_registry' });
});

const projectionCases: [string, (snapshot: Snapshot) => void][] = [
  ['labs', snapshot => { snapshot.labs.push({ id: 'gamma' }); }],
  ['model aliases', snapshot => { snapshot.models[0]!.aliases = []; }],
  ['missing model', snapshot => { snapshot.models.splice(1, 1); snapshot.results = snapshot.results.filter(r => r.model !== 'alpha/one-2'); snapshot.support = snapshot.support.filter(r => r.model !== 'alpha/one-2'); }],
  ['redirects', snapshot => { snapshot.redirects = []; }],
  ['harness metadata', snapshot => { Object.assign(snapshot.harnesses.find(row => row.id === 'h-one')!, { vendor: 'beta', kind: 'ide' }); }],
  ['benchmark link-outs', snapshot => { snapshot.benchmarks.find(row => row.id === 'bench-b')!.url = 'https://www.tbench.ai/'; }],
  ['source definitions', snapshot => { snapshot.sources[2]!.url = snapshot.sources[0]!.url; }],
  ['registry revision', snapshot => { snapshot.sources[1]!.revision = 'a'.repeat(64); }],
  ['registry counts', snapshot => { snapshot.sources[1]!.records_used++; }],
];

for (const [section, mutate] of projectionCases) {
  test(`R11 — reject a schema-valid change to ${section}`, () => {
    const registry = validateRegistry({ ...registryInput(), benchmarks: prior().benchmarks });
    const candidate = prior();
    mutate(candidate);
    parseSnapshot(candidate);
    assert.throws(() => checkSnapshotRegistry(candidate, registry, revision), { code: 'snapshot_registry' });
  });
}

test('R12 — additions extend the approved projection without changing prior rows', () => {
  const input = { ...registryInput(), benchmarks: prior().benchmarks };
  const published = validateRegistry(input);
  input.models[0]!.aliases.push('alpha/one-1-short');
  input.models.push({ id: 'beta/two-2', aliases: [] });
  const extended = validateRegistry(input);
  assert(extendsRegistry(published, extended));
  assert.throws(() => checkSnapshotRegistry(prior(), extended, revision), { code: 'snapshot_registry' });
  input.harnesses.find(row => row.id === 'h-one')!.vendor = 'beta';
  assert(!extendsRegistry(published, validateRegistry(input)));
});

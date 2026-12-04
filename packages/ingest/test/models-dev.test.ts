import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { download, MODELS_DEV_URL } from '../src/sources.ts';
import { assembleSnapshot } from '../src/snapshot.ts';
import { collectModelFacts, decodeModelFeed, proposeModels } from '../src/models-dev.ts';
import { validateRegistry } from '../src/registry.ts';
import { collectTerminalResults } from '../src/terminal-bench.ts';
import { COMMIT, DAY, MARKER, feed, prior, registryInput, replaceListing } from './fixtures.ts';

const registry = () => validateRegistry(registryInput());
const collect = (raw: unknown, committed = prior()) => collectModelFacts(raw, registry(), committed);
const model = (raw: unknown) => collect(raw).models.find(({ id }) => id === 'alpha/one-1')!;

test('M1 — failure, redirect, oversized body or invalid object aborts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wom-model-test-'));
  try {
    for (const status of [302, 404, 503]) {
      await assert.rejects(download(MODELS_DEV_URL, join(dir, 'unused'), 8, async () => new Response('', { status })),
        { code: 'download_failed' });
    }
    const chunks = new ReadableStream<Uint8Array>({ start(c) {
      c.enqueue(new Uint8Array(5));
      c.enqueue(new Uint8Array(5));
      c.close();
    } });
    await assert.rejects(download(MODELS_DEV_URL, join(dir, 'capped'), 8, async () => new Response(chunks)),
      { code: 'download_limit' });
    for (const value of ['{', '[]', 'null', 'true']) {
      assert.throws(() => decodeModelFeed(Buffer.from(value)), { code: 'models_json' });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M2 — missing/malformed configured provider aborts', () => {
  for (const raw of [{ alpha: feed().alpha }, { ...feed(), beta: { models: [] } }]) {
    assert.throws(() => collect(raw), { code: 'models_provider' });
  }
});

test('M3 — absent listing withdraws existing model, never invents its facts', () => {
  const raw = feed();
  const noListing = { ...raw, alpha: { models: { 'one-2': raw.alpha.models['one-2'] } } };
  const existing = prior().models[0]!;
  assert.deepEqual(model(noListing), { ...existing, status: 'withdrawn' });
  const committed = prior();
  committed.models = committed.models.filter(row => row.id !== existing.id);
  assert.throws(() => collect(noListing, committed), { code: 'models_missing_facts' });
});

test('M4 — an explicit non-chat facts listing is treated as missing', () => {
  for (const type of ['embedding', 'audio', null]) {
    const previous = prior().models[0]!;
    const raw = replaceListing({ type, cost: { input: 123 } });
    assert.deepEqual(model({ ...raw, alpha: { models: {
      ...raw.alpha.models, 'chat-alias': { canonical_model_id: 'alpha/one-1', limit: { context: 42 } },
    } } }), { ...previous, status: 'withdrawn' });
  }
});

test('M5 — exact slug wins; otherwise sorted key wins in either input order', () => {
  const listings = [
    ['alias-z', { canonical_model_id: 'alpha/one-1', limit: { context: 50 } }],
    ['alias-a', { canonical_model_id: 'alpha/one-1', limit: { context: 40 } }],
  ] as const;
  for (const ordered of [listings, [...listings].reverse()]) {
    const raw = feed();
    assert.equal(model({ ...raw, alpha: { models: { ...Object.fromEntries(ordered), ...raw.alpha.models } } }).context_tokens, 200000);
    assert.equal(model({ ...raw, alpha: { models: { ...Object.fromEntries(ordered), 'one-2': raw.alpha.models['one-2'] } } }).context_tokens, 40);
  }
});

test('M6 — canonical id fallback is case-insensitive', () => {
  const raw = feed();
  assert.equal(model({ ...raw, alpha: { models: {
    'mixed-1': { canonical_model_id: 'AlPhA/OnE-1', limit: { context: 42 } },
    'one-2': raw.alpha.models['one-2'],
  } } }).context_tokens, 42);
});

test('M7 — dates preserve the allowed precision and reject impossible dates', () => {
  const valid = model(replaceListing({ release_date: '2024-02', knowledge: '2024' }));
  assert.equal(valid.release_date, '2024-02');
  assert.equal(valid.knowledge_cutoff, '2024');
  const leap = model(replaceListing({ release_date: '2024-02-29', knowledge: '2023-07' }));
  assert.equal(leap.release_date, '2024-02-29');
  assert.equal(leap.knowledge_cutoff, '2023-07');
  const baseline = collect(feed()).audit.warnings.get('invalid_date') ?? 0;
  for (const [release_date, knowledge] of [['2024', '2024-2'], ['2025-02-29', '2025-13'], ['garbage', '2024-04-31']]) {
    const imported = collect(replaceListing({ release_date, knowledge }));
    assert.equal(imported.models[0]!.release_date, null);
    assert.equal(imported.models[0]!.knowledge_cutoff, null);
    assert.equal(imported.audit.warnings.get('invalid_date'), baseline + 2);
  }
});

test('M8 — bad or missing price is null, while a valid price rounds', () => {
  assert.deepEqual(model(replaceListing({})).usd_per_mtok, { input: null, output: null, cache_read: null, cache_write: null });
  assert.deepEqual(model(replaceListing({ cost: {
    input: -1, output: Infinity, cache_read: '3', cache_write: 0.0123456789, tiers: MARKER,
  } })).usd_per_mtok, { input: null, output: null, cache_read: null, cache_write: 0.0123457 });
});

test('M9 — token counts are bounded integers, never coerced', () => {
  for (const value of [undefined, 0, 1.5, '500', 100000001]) {
    const row = model(replaceListing({ limit: { context: value, output: value } }));
    assert.equal(row.context_tokens, null);
    assert.equal(row.max_output_tokens, null);
  }
  assert.equal(model(replaceListing({ limit: { context: 100000000 } })).context_tokens, 100000000);
});

test('M10 — only settable closed effort labels from effort options survive', () => {
  assert.deepEqual(model(replaceListing({ reasoning_options: { type: 'effort', values: ['high'] } })).efforts, []);
  const imported = collect(replaceListing({ reasoning_options: [
    { type: 'toggle', values: ['minimal'] }, { type: 'budget_tokens', values: ['low'] },
    { type: 'effort', values: ['high', 'none', 'default', MARKER, 'high'] },
  ] }));
  assert.deepEqual(imported.models[0]!.efforts, ['none', 'high']);
  assert.equal(imported.audit.warnings.get('unknown_effort'), 2);
});

test('M11 — unknown status retains previous facts and marks the skipped model', () => {
  const imported = collect(replaceListing({ status: MARKER, cost: { input: 123 } }));
  assert.deepEqual(imported.models[0], prior().models[0]);
  assert.deepEqual(imported.unknownStatus, ['alpha/one-1']);
  assert.equal(imported.audit.skipped.get('unknown_status'), 1);
});

test('M12 — unknown modalities are dropped, and recognised ones are a sorted set', () => {
  const row = model(replaceListing({ modalities: { input: ['video', 'text', MARKER, 'text', 'image'] } }));
  assert.deepEqual(row.input_modalities, ['text', 'image', 'video']);
});

test('M13 — display strings do not enter the assembled snapshot', () => {
  const raw = Object.fromEntries(Object.entries(feed()).map(([provider, item]) => [provider, {
    name: MARKER, doc: MARKER, models: Object.fromEntries(Object.entries(item.models).map(([key, listing]) => [key, {
      ...listing, name: MARKER, description: MARKER, family: MARKER,
    }])),
  }]));
  const reg = registry();
  const snapshot = assembleSnapshot({ registry: reg, day: DAY, previous: prior(),
    revisions: { registry: COMMIT, 'models-dev': COMMIT, 'terminal-bench': COMMIT } },
  collectModelFacts(raw, reg, prior()), collectTerminalResults([], reg));
  assert.equal(snapshot.models.length, 3);
  assert.ok(!JSON.stringify(snapshot).includes(MARKER));
});

test('M14 — unknown fields are ignored; special keys even in unused feed blocks abort', () => {
  assert.deepEqual(model(replaceListing({ extra: MARKER })), model(replaceListing({})));
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(() => collect({ ...feed(), unused: { nested: [{ [key]: 1 }] } }), { code: 'models_forbidden_key' });
  }
});

test('M15 — more than half would be newly withdrawn, so abort', () => {
  assert.throws(() => collect({ ...feed(), alpha: { models: {} } }), { code: 'models_mass_withdrawal' });
});

test('M16 — factor > 2 and status transitions request acknowledgement', () => {
  const raw = feed();
  const imported = collect({ ...raw, alpha: { models: { 'one-1': {
    ...raw.alpha.models['one-1'], cost: { ...raw.alpha.models['one-1'].cost, input: 6, output: 6 },
    status: 'deprecated', limit: { context: 99000, output: 64000 },
  } } } });
  assert.deepEqual(imported.acknowledgements, [
    { id: 'alpha/one-1', fields: ['context_tokens', 'usd_per_mtok.output', 'status'] },
    { id: 'alpha/one-2', fields: ['status'] },
  ]);
  assert.deepEqual(proposeModels(raw, registry()).candidates, []);
});

test('M17 — cross-lab canonical listing cannot overwrite first-party facts', () => {
  const source = feed();
  Object.assign(source.alpha.models['one-1']!, { canonical_model_id: 'beta/two-1' });
  const baseline = prior().models[0]!;
  const facts = collectModelFacts(source, validateRegistry(registryInput()), prior()).models[0]!;
  assert.equal(facts.status, 'withdrawn');
  assert.equal(facts.context_tokens, baseline.context_tokens);
});

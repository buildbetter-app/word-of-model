import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { test } from 'node:test';
import { checkCanaryControls } from '../support/canary-controls.ts';
import { walkTranscript } from '../support/leaf-walk.ts';
import { Sandbox } from '../support/process.ts';
import { FIXTURE_BUNDLE, REAL_BUNDLE, Transcript } from '../support/transcript.ts';
import type { Scenario, ScenarioResult } from '../support/transcript.ts';
import { e1, e2, e3, e14, realSnapshot } from './catalog.ts';
import { e4, e5, e6, e13, e16 } from './reviews.ts';
import { e10, e11 } from './safety.ts';
import { e7, e8, e9 } from './transports.ts';

const tests = [
  ['E1', 'offline day one', e1],
  ['E2', 'stdio MCP without configuration', e2],
  ['E3', 'launch state', e3],
  ['E4', 'admin and registration', e4],
  ['E5', 'submit, update, idempotency and deletion', e5],
  ['E6', 'public reviews, weighting and moderation', e6],
  ['E7', 'Streamable HTTP MCP in both eras', e7],
  ['E8', 'stdio with configured service', e8],
  ['E9', 'HTTP edges and origin isolation', e9],
  ['E10', 'canary at public boundaries', e10],
  ['E11', 'untrusted service responses', e11],
  ['E13', 'SQLite durability and redirects', e13],
  ['E14', 'real catalog smoke', e14],
  ['E16', 'daily quotas, 001 upgrade and bounded scans', e16],
] as const;

await test('Word of Model from the built bundles', async (t) => {
  const transcript = new Transcript();
  const results: Partial<Record<Scenario, ScenarioResult>> = Object.fromEntries([
    ...tests.map(([id]) => [id, 'not_run']), ['E12', 'not_run'],
  ]);
  let catalogVersion: string | null = null;
  t.after(() => {
    transcript.finish(results, catalogVersion);
    t.diagnostic(`Artifact: e2e/artifacts/${basename(transcript.dir)}/`);
  });
  catalogVersion = realSnapshot().catalog_version;
  assert(existsSync(REAL_BUNDLE) && existsSync(FIXTURE_BUNDLE),
    'Built bundles missing: run pnpm build before pnpm e2e');

  for (const [id, name, run] of tests) {
    await t.test(`${id} ${name}`, async () => {
      results[id] = 'failed';
      const box = new Sandbox(id, id === 'E14' ? REAL_BUNDLE : FIXTURE_BUNDLE, transcript);
      try { await run(box); } finally { await box.close(); }
      results[id] = 'passed';
    });
  }
  // Run last so that the walk covers durability and the real-catalog smoke too.
  await t.test('E12 string leaves in the saved artifact', () => {
    results.E12 = 'failed';
    checkCanaryControls();
    walkTranscript(transcript);
    results.E12 = 'passed';
  });
});

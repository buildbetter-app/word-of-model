// Smoke-only stand-in for Slice A's seam. It is never an input to either bundle.
import type { Catalog } from '@wom/catalog';
import { CANNED_BENCHMARKS, CANNED_LOOKUP, FIXTURE_SNAPSHOT } from '@wom/contract/fixtures';

import manifest from '../../../package.json' with { type: 'json' };
import { runCli } from '../src/program.ts';

const catalog: Catalog = {
  version: FIXTURE_SNAPSHOT.catalog_version,
  snapshot: FIXTURE_SNAPSHOT,
  lookup: () => CANNED_LOOKUP,
  getBenchmarks: () => CANNED_BENCHMARKS,
  resolveModel(input) {
    switch (input) {
      case 'alpha/one-1':
      case 'alpha/one-1-20250101': return 'alpha/one-1';
      case 'alpha/one-2': return 'alpha/one-2';
      case 'beta/two-0':
      case 'beta/two-1': return 'beta/two-1';
      default: return null;
    }
  },
  resolveHarness(input) {
    switch (input) {
      case 'h-one':
      case 'hone': return 'h-one';
      case 'h-two': return 'h-two';
      default: return null;
    }
  },
};

process.exitCode = await runCli(process.argv.slice(2), {
  version: manifest.version, catalogVersion: catalog.version, catalog: () => catalog,
});

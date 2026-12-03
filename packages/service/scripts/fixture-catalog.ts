// Smoke support only: the production Catalog implementation belongs to slice A.
import type { Catalog } from '@wom/catalog';
import { WomError } from '@wom/contract';
import type { Snapshot } from '@wom/contract';
import { CANNED_BENCHMARKS, CANNED_LOOKUP, FIXTURE_SNAPSHOT } from '@wom/contract/fixtures';

export function fixtureCatalog(snapshot: Snapshot = FIXTURE_SNAPSHOT): Catalog {
  return {
    snapshot,
    version: snapshot.catalog_version,
    resolveModel(id) {
      return snapshot.models.find((model) => model.id === id || model.aliases.includes(id))?.id
        ?? snapshot.redirects.find((redirect) => redirect.from === id)?.to
        ?? null;
    },
    resolveHarness(id) {
      return snapshot.harnesses.find((harness) => harness.id === id || harness.aliases.includes(id))?.id ?? null;
    },
    lookup(input) {
      if (input.query === 'one-1') return structuredClone(CANNED_LOOKUP);
      if (input.query === 'fixture-extra') {
        const malformed = { ...structuredClone(CANNED_LOOKUP), extra: true };
        return malformed;
      }
      if (input.query === 'fixture-error') throw new Error('synthetic-dependency-diagnostic');
      return { contract: 1, catalog_version: snapshot.catalog_version, status: 'not_found', matches: [], truncated: false };
    },
    getBenchmarks(input) {
      if (input.model === 'alpha/one-1' && input.limit === 20 && input.harness === undefined && input.benchmark === undefined) {
        return structuredClone(CANNED_BENCHMARKS);
      }
      throw new WomError('unknown_benchmark');
    },
  };
}

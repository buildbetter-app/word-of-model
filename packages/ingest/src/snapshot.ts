import { CatalogVersion, SET_EFFORTS, SNAPSHOT_SCHEMA_VERSION } from '@wom/contract';
import type { BenchmarkResult, HarnessModelSupport, IsoDate, Revision, Snapshot, SourceId } from '@wom/contract';
import type { ModelImport } from './models-dev.ts';
import { checkSnapshotRegistry, registryCounts, registryProjection, sourceDefinitions, type Registry } from './registry.ts';
import { compare, fail, jsonText } from './shared.ts';
import type { TerminalImport } from './terminal-bench.ts';

export type Revisions = Record<SourceId, Revision>;

function observedSupport(results: BenchmarkResult[]): HarnessModelSupport[] {
  const byPair = new Map<string, { newest: BenchmarkResult & { harness: string }; efforts: Set<string> }>();
  for (const result of results) {
    if (result.harness === null) continue;
    const key = `${result.harness}\0${result.model}`;
    const pair = byPair.get(key) ?? { newest: { ...result, harness: result.harness }, efforts: new Set<string>() };
    if (result.effort !== null) pair.efforts.add(result.effort);
    if (result.result_date > pair.newest.result_date) pair.newest = { ...result, harness: result.harness };
    byPair.set(key, pair);
  }
  // Results are already in snapshot order, so an equal newest date has a stable benchmark tie-break.
  return [...byPair.entries()].sort(([a], [b]) => compare(a, b)).map(([, { newest, efforts }]) => ({
    harness: newest.harness, model: newest.model, evidence: 'benchmark_observed',
    efforts: SET_EFFORTS.filter(value => efforts.has(value)), benchmark: newest.benchmark, last_result_date: newest.result_date,
  }));
}

export function assembleSnapshot(
  { registry, previous, day, revisions }: { registry: Registry; previous: Snapshot; day: IsoDate; revisions: Revisions },
  models: ModelImport, terminal: TerminalImport,
): Snapshot {
  const projection = registryProjection(registry);
  const counts = {
    'models-dev': { records_used: models.audit.used, records_skipped: models.audit.recordsSkipped },
    registry: registryCounts(registry, projection),
    'terminal-bench': { records_used: terminal.audit.used, records_skipped: terminal.audit.recordsSkipped },
  };
  return checkSnapshotRegistry({
    schema_version: SNAPSHOT_SCHEMA_VERSION,
    // The version is allocated only after a substantive change is found.
    catalog_version: previous.catalog_version,
    sources: sourceDefinitions.map(source => ({
      ...source, retrieved_on: day, revision: revisions[source.id], ...counts[source.id],
    })),
    ...projection,
    models: models.models,
    results: terminal.results,
    support: observedSupport(terminal.results),
  }, registry, revisions.registry);
}

export function substantiveChange(previous: Snapshot, next: Snapshot): boolean {
  function comparable({ catalog_version: _version, sources, ...rest }: Snapshot): string {
    return jsonText({ ...rest, sources: sources.map(({ retrieved_on: _date, revision, ...row }) =>
      row.id === 'registry' ? { ...row, revision } : row) });
  }
  return comparable(previous) !== comparable(next);
}

export function nextVersion(previous: CatalogVersion, day: IsoDate): CatalogVersion {
  const sequence = previous.slice(0, 10) === day ? Number(previous.slice(11)) + 1 : 1;
  const version = CatalogVersion.safeParse(`${day}.${sequence}`);
  if (!version.success) fail('catalog_version_limit');
  return version.data;
}

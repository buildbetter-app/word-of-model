import {
  BenchmarksOutput, CONTRACT_VERSION, LookupOutput, OBSERVED_MAX, Snapshot, WomError, parseOutput, splitModelId,
} from '@wom/contract';
import type {
  BenchmarkResult, BenchmarksInput, CatalogVersion, Harness, HarnessId, HarnessModelSupport,
  LookupInput, Match, Model, ModelId, ResultRow,
} from '@wom/contract';

export interface Catalog {
  readonly version: CatalogVersion;
  readonly snapshot: Snapshot;
  lookup(input: LookupInput): LookupOutput;
  getBenchmarks(input: BenchmarksInput): BenchmarksOutput;
  resolveModel(idOrAlias: string): ModelId | null;
  resolveHarness(idOrAlias: string): HarnessId | null;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function key(...values: (string | null)[]): string {
  return values.join('\0');
}

function requireIntegrity(condition: boolean): asserts condition {
  if (!condition) throw new WomError('internal');
}

function ordered<T>(rows: readonly T[], keyOf: (row: T) => string): void {
  let previous: string | undefined;
  for (const row of rows) {
    const current = keyOf(row);
    requireIntegrity(previous === undefined || previous < current);
    previous = current;
  }
}

const idOf = (row: { id: string }) => row.id;
const resultKey = (r: BenchmarkResult) => key(r.benchmark, r.benchmark_version, r.model, r.harness, r.effort);
const pairKey = (r: { harness: HarnessId; model: ModelId }) => key(r.harness, r.model);

/** Verify P1–P7 after parsing the strict entity schemas. */
export function parseSnapshot(json: unknown): Snapshot {
  try {
    const snapshot = parseOutput(Snapshot, json);
    const { sources, labs, models, redirects, harnesses, benchmarks, results, support } = snapshot;
    for (const rows of [sources, labs, models, harnesses, benchmarks]) ordered(rows, idOf);
    ordered(redirects, row => row.from);
    ordered(results, resultKey);
    ordered(support, pairKey);

    const labIds = new Set(labs.map(idOf));
    const modelIds = new Set(models.map(idOf));
    const modelNames = new Set(modelIds);
    const harnessIds = new Set(harnesses.map(idOf));
    const harnessNames = new Set(harnessIds);
    const sourceIds = new Set(sources.map(idOf));
    const benchmarkById = new Map(benchmarks.map(row => [row.id, row]));

    for (const model of models) {
      // ModelId in the contract also checks the structural slug rules for ids and aliases.
      requireIntegrity(labIds.has(model.lab) && splitModelId(model.id)?.lab === model.lab);
      ordered(model.aliases, alias => alias);
      for (const alias of model.aliases) {
        requireIntegrity(splitModelId(alias)?.lab === model.lab && !modelNames.has(alias));
        modelNames.add(alias);
      }
      requireIntegrity(sourceIds.has(model.source));
    }
    for (const redirect of redirects) {
      requireIntegrity(!modelNames.has(redirect.from) && modelIds.has(redirect.to));
      modelNames.add(redirect.from);
    }
    for (const harness of harnesses) {
      requireIntegrity(harness.vendor === null || labIds.has(harness.vendor));
      ordered(harness.aliases, alias => alias);
      for (const alias of harness.aliases) {
        requireIntegrity(!harnessNames.has(alias));
        harnessNames.add(alias);
      }
      requireIntegrity(sourceIds.has(harness.source));
    }
    for (const benchmark of benchmarks) {
      const included = benchmark.availability === 'included';
      requireIntegrity((benchmark.link_out_reason === null) === included && (benchmark.source !== null) === included);
      requireIntegrity(benchmark.source === null || sourceIds.has(benchmark.source));
    }
    const observedPairs = new Set<string>();
    for (const result of results) {
      requireIntegrity(modelIds.has(result.model) && (result.harness === null || harnessIds.has(result.harness)));
      const benchmark = benchmarkById.get(result.benchmark);
      requireIntegrity(benchmark?.availability === 'included' && benchmark.source === result.source && benchmark.metric === result.metric);
      if (result.harness !== null) observedPairs.add(key(result.harness, result.model));
    }
    for (const row of support) {
      requireIntegrity(harnessIds.has(row.harness) && modelIds.has(row.model) && benchmarkById.has(row.benchmark) && observedPairs.has(pairKey(row)));
    }
    return snapshot;
  } catch {
    // Never expose dependency errors or malformed snapshot input to a caller.
    throw new WomError('internal');
  }
}

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

type Candidate = { kind: 'model'; entity: Model; redirects: string[] } | { kind: 'harness'; entity: Harness };
type Qualified = { candidate: Candidate; rank: number; matchedBy: Match['matched_by'] };

function qualify(candidate: Candidate, exact: string, normalized: string): Qualified | null {
  const { id, aliases } = candidate.entity;
  if (exact === id) return { candidate, rank: 0, matchedBy: 'id' };
  if (aliases.includes(exact)) return { candidate, rank: 0, matchedBy: 'alias' };
  if (candidate.kind === 'model' && candidate.redirects.includes(exact)) return { candidate, rank: 0, matchedBy: 'redirect' };
  if (normalized.length === 0) return null;
  const names = [id, ...aliases];
  if (names.some(name => norm(name) === normalized || norm(splitModelId(name)?.slug ?? '') === normalized)) {
    return { candidate, rank: 1, matchedBy: 'normalized' };
  }
  if (normalized.length >= 3 && names.some(name => norm(name).includes(normalized))) {
    return { candidate, rank: 2, matchedBy: 'partial' };
  }
  return null;
}

function versions(a: string, b: string): number {
  const partsA = a.split('.').map(Number);
  const partsB = b.split('.').map(Number);
  for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
    const difference = (partsA[i] ?? 0) - (partsB[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function freezeTree(value: unknown): void {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return;
  for (const child of Object.values(value)) freezeTree(child);
  Object.freeze(value);
}

export function createCatalog(inputSnapshot: Snapshot): Catalog {
  const snapshot = parseSnapshot(inputSnapshot);
  freezeTree(snapshot);
  const version = snapshot.catalog_version;
  const modelNames = new Map<string, Model>();
  const harnessNames = new Map<string, Harness>();
  const redirectSources = new Map<ModelId, string[]>();
  const modelCounts = new Map<ModelId, number>();
  const harnessCounts = new Map<HarnessId, number>();
  for (const model of snapshot.models) {
    for (const name of [model.id, ...model.aliases]) modelNames.set(name, model);
  }
  for (const { from, to } of snapshot.redirects) {
    const model = modelNames.get(to);
    requireIntegrity(model !== undefined);
    modelNames.set(from, model);
    const sources = redirectSources.get(to) ?? [];
    sources.push(from);
    redirectSources.set(to, sources);
  }
  for (const harness of snapshot.harnesses) {
    for (const name of [harness.id, ...harness.aliases]) harnessNames.set(name, harness);
  }
  const candidates: Candidate[] = [
    ...snapshot.models.map(entity => ({ kind: 'model' as const, entity, redirects: redirectSources.get(entity.id) ?? [] })),
    ...snapshot.harnesses.map(entity => ({ kind: 'harness' as const, entity })),
  ];
  const benchmarks = new Map(snapshot.benchmarks.map(row => [row.id, row]));
  const resultGroups = new Map<string, number>();
  const groupOf = (r: BenchmarkResult) => key(r.benchmark, r.benchmark_version);
  for (const result of snapshot.results) {
    modelCounts.set(result.model, (modelCounts.get(result.model) ?? 0) + 1);
    if (result.harness !== null) harnessCounts.set(result.harness, (harnessCounts.get(result.harness) ?? 0) + 1);
    const group = groupOf(result);
    resultGroups.set(group, (resultGroups.get(group) ?? 0) + 1);
  }
  const ranks = new Map<string, number>();
  const rows = snapshot.results.slice().sort((a, b) =>
    compare(a.benchmark, b.benchmark) || versions(b.benchmark_version, a.benchmark_version) ||
    (benchmarks.get(a.benchmark)?.higher_is_better ? b.score - a.score : a.score - b.score) || compare(a.model, b.model),
  ).map((result): ResultRow => {
    const group = groupOf(result);
    const rank = (ranks.get(group) ?? 0) + 1;
    const of = resultGroups.get(group);
    requireIntegrity(of !== undefined);
    ranks.set(group, rank);
    return { ...result, rank, of };
  });
  const newest = (by: 'model' | 'harness') => (a: HarnessModelSupport, b: HarnessModelSupport) =>
    compare(b.last_result_date, a.last_result_date) || compare(a[by], b[by]);

  function asMatch({ candidate, matchedBy }: Qualified): Match {
    const { entity } = candidate;
    if (candidate.kind === 'model') {
      return { kind: 'model', matched_by: matchedBy, model: candidate.entity,
        benchmark_results: modelCounts.get(entity.id) ?? 0,
        observed_harnesses: snapshot.support.filter(r => r.model === entity.id).sort(newest('harness'))
          .slice(0, OBSERVED_MAX).map(r => r.harness) };
    }
    return { kind: 'harness', matched_by: matchedBy, harness: candidate.entity,
      benchmark_results: harnessCounts.get(entity.id) ?? 0,
      observed_models: snapshot.support.filter(r => r.harness === entity.id).sort(newest('model'))
        .slice(0, OBSERVED_MAX).map(r => r.model) };
  }

  function lookup({ query, kind, limit }: LookupInput): LookupOutput {
    const exact = query.trim().toLowerCase();
    const normalized = norm(query);
    const matches: Qualified[] = [];
    for (const candidate of candidates) {
      if (kind !== undefined && candidate.kind !== kind) continue;
      const entry = qualify(candidate, exact, normalized);
      if (entry?.rank === 0) {
        return parseOutput(LookupOutput, { contract: CONTRACT_VERSION, catalog_version: version,
          status: 'resolved', matches: [asMatch(entry)], truncated: false });
      }
      if (entry !== null) matches.push(entry);
    }
    matches.sort((a, b) => a.rank - b.rank || compare(a.candidate.entity.id, b.candidate.entity.id));
    const [first, second] = matches;
    const resolved = first?.rank === 1 && second?.rank !== 1;
    return parseOutput(LookupOutput, {
      contract: CONTRACT_VERSION, catalog_version: version,
      status: resolved ? 'resolved' : first === undefined ? 'not_found' : 'ambiguous',
      matches: matches.slice(0, resolved ? 1 : limit).map(asMatch),
      truncated: !resolved && matches.length > limit,
    });
  }

  function getBenchmarks(input: BenchmarksInput): BenchmarksOutput {
    const model = input.model === undefined ? undefined : modelNames.get(input.model)?.id;
    if (input.model !== undefined && model === undefined) throw new WomError('unknown_model');
    const harness = input.harness === undefined ? undefined : harnessNames.get(input.harness)?.id;
    if (input.harness !== undefined && harness === undefined) throw new WomError('unknown_harness');
    const benchmark = input.benchmark === undefined ? undefined : benchmarks.get(input.benchmark);
    if (input.benchmark !== undefined && benchmark === undefined) throw new WomError('unknown_benchmark');
    const filtered = rows.filter(row => (model === undefined || row.model === model) &&
      (harness === undefined || row.harness === harness) && (benchmark === undefined || row.benchmark === benchmark.id));
    const results = filtered.slice(0, input.limit);
    const sourceIds = new Set(results.map(row => row.source));
    const linkOuts = (benchmark === undefined ? snapshot.benchmarks : [benchmark]).flatMap(row =>
      row.link_out_reason === null ? [] : [{ benchmark: row.id, url: row.url, reason: row.link_out_reason }]);
    return parseOutput(BenchmarksOutput, {
      contract: CONTRACT_VERSION, catalog_version: version, results, link_outs: linkOuts,
      sources: snapshot.sources.filter(row => sourceIds.has(row.id)).map(({ id, url, licence, retrieved_on }) => ({ id, url, licence, retrieved_on })),
      truncated: filtered.length > input.limit,
    });
  }

  return Object.freeze({
    version, snapshot, lookup, getBenchmarks,
    resolveModel: (name: string) => modelNames.get(name)?.id ?? null,
    resolveHarness: (name: string) => harnessNames.get(name)?.id ?? null,
  });
}

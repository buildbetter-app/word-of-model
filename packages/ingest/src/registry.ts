import { isDeepStrictEqual } from 'node:util';
import { parseSnapshot } from '@wom/catalog';
import {
  Benchmark, CatalogVersion, ENUMS, Harness, IsoDate, LabId, ModelId, PartialDate,
  ProviderKey, Redirect, Revision, SOURCE_URLS, URLS, UpstreamKey, Version, splitModelId,
} from '@wom/contract';
import type { Snapshot } from '@wom/contract';
import { z } from 'zod';
import { compare, fail, forbiddenKey, object, own, type IngestCode } from './shared.ts';

const Labs = z.array(z.strictObject({ id: LabId, models_dev_provider: ProviderKey }));
const Models = z.array(z.strictObject({ id: ModelId, aliases: z.array(ModelId) }));
const Redirects = z.array(Redirect);
const Harnesses = z.array(Harness.omit({ source: true }).extend({ verified_on: IsoDate.nullable() }));
const Benchmarks = z.array(Benchmark);

export const REGISTRY_FILES = ['labs', 'models', 'redirects', 'harnesses', 'benchmarks', 'source-aliases'] as const;
export type RegistryInput = {
  labs: z.infer<typeof Labs>;
  models: z.infer<typeof Models>;
  redirects: z.infer<typeof Redirects>;
  harnesses: z.infer<typeof Harnesses>;
  benchmarks: z.infer<typeof Benchmarks>;
  'source-aliases': { 'terminal-bench': Record<string, ModelId> };
};
export type Registry = Omit<RegistryInput, 'source-aliases'> & { terminalAliases: ReadonlyMap<string, ModelId> };

function parsed<S extends z.ZodType>(schema: S, value: unknown, code: IngestCode): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) fail(code);
  return result.data;
}

function claim(set: Set<string>, value: string, code: IngestCode): void {
  if (set.has(value)) fail(code);
  set.add(value);
}

function requireOrder(values: string[], code: IngestCode): void {
  let previous: string | undefined;
  for (const value of values) {
    if (previous !== undefined && previous >= value) fail(code);
    previous = value;
  }
}

function checkModelGrammar(value: unknown, fields: string[]): void {
  if (!Array.isArray(value)) return;
  for (const row of value) {
    const entry = object(row);
    for (const field of fields) {
      const part = own(entry, field);
      for (const id of Array.isArray(part) ? part : [part]) {
        if (typeof id === 'string' && !ModelId.safeParse(id).success) fail('registry_model_slug');
      }
    }
  }
}

export function validateRegistry(input: unknown): Registry {
  const raw = object(input);
  if (raw === null || Object.keys(raw).length !== REGISTRY_FILES.length || !REGISTRY_FILES.every(name => Object.hasOwn(raw, name))) {
    fail('registry_shape');
  }
  checkModelGrammar(raw.models, ['id', 'aliases']);
  checkModelGrammar(raw.redirects, ['from', 'to']);
  const labs = parsed(Labs, raw.labs, 'registry_shape');
  const models = parsed(Models, raw.models, 'registry_shape');
  const redirects = parsed(Redirects, raw.redirects, 'registry_redirect');
  const harnesses = parsed(Harnesses, raw.harnesses, 'registry_harness');
  const benchmarks = parsed(Benchmarks, raw.benchmarks, 'registry_benchmark');
  const labIds = new Set<string>();
  const providers = new Set<string>();
  for (const lab of labs) {
    claim(labIds, lab.id, 'registry_identity');
    claim(providers, lab.models_dev_provider, 'registry_identity');
  }
  requireOrder(models.map(row => row.id), 'registry_identity');
  const modelIds = new Set(models.map(row => row.id));
  const modelNames = new Set(modelIds);
  for (const row of models) {
    const lab = splitModelId(row.id)?.lab;
    if (lab === undefined || !labIds.has(lab)) fail('registry_identity');
    requireOrder(row.aliases, 'registry_identity');
    for (const alias of row.aliases) {
      if (splitModelId(alias)?.lab !== lab) fail('registry_identity');
      claim(modelNames, alias, 'registry_identity');
    }
  }
  for (const row of redirects) {
    if (!modelIds.has(row.to)) fail('registry_redirect');
    claim(modelNames, row.from, 'registry_redirect');
  }
  requireOrder(harnesses.map(row => row.id), 'registry_harness');
  const harnessNames = new Set(harnesses.map(row => row.id));
  for (const harness of harnesses) {
    if (harness.vendor !== null && !labIds.has(harness.vendor)) fail('registry_harness');
    requireOrder(harness.aliases, 'registry_harness');
    for (const alias of harness.aliases) claim(harnessNames, alias, 'registry_harness');
  }
  for (const id of ['direct-api', 'other']) {
    const row = harnesses.find(row => row.id === id);
    if (row?.kind !== 'pseudo' || row.verified_on === null) fail('registry_harness');
  }
  const benchmarkIds = new Set<string>();
  for (const row of benchmarks) {
    claim(benchmarkIds, row.id, 'registry_benchmark');
    const included = row.availability === 'included';
    if ((row.link_out_reason === null) !== included || (row.source !== null) !== included) fail('registry_benchmark');
  }

  const aliasFiles = object(raw['source-aliases']);
  const aliasRows = object(own(aliasFiles, 'terminal-bench'));
  if (aliasFiles === null || aliasRows === null || Object.keys(aliasFiles).length !== 1) fail('registry_source_alias');
  const terminalAliases = new Map<string, ModelId>();
  for (const [key, input] of Object.entries(aliasRows)) {
    if (forbiddenKey(key) || !UpstreamKey.safeParse(key).success || typeof input !== 'string' || !modelIds.has(input)) {
      fail('registry_source_alias');
    }
    terminalAliases.set(key, input);
  }
  return { labs, models, redirects, harnesses, benchmarks, terminalAliases };
}

function modelNames(registry: Registry): Set<ModelId> {
  return new Set([...registry.models.flatMap(({ id, aliases }) => [id, ...aliases]), ...registry.redirects.map(row => row.from)]);
}

export function checkAppendOnly(previous: Registry, registry: Registry): void {
  const names = modelNames(registry);
  const redirects = new Set(registry.redirects.map(row => row.from));
  for (const id of modelNames(previous)) if (!names.has(id)) fail('registry_append_only');
  for (const row of previous.redirects) if (!redirects.has(row.from)) fail('registry_append_only');
}

export function publishedHarnesses(registry: Registry): Harness[] {
  return registry.harnesses.filter(row => row.verified_on !== null).map(({ id, aliases, vendor, kind }) =>
    ({ id, aliases: [...aliases], vendor, kind, source: 'registry' }));
}

export const sourceDefinitions = [
  { id: 'models-dev', url: SOURCE_URLS['models-dev'], licence: 'MIT' },
  { id: 'registry', url: SOURCE_URLS.registry, licence: 'MIT' },
  { id: 'terminal-bench', url: SOURCE_URLS['terminal-bench'], licence: 'Apache-2.0' },
] as const;

export function registryProjection(registry: Registry) {
  return {
    labs: registry.labs.map(({ id }) => ({ id })).sort(byId),
    models: registry.models.map(({ id, aliases }) => ({ id, lab: splitModelId(id)!.lab, aliases, source: 'models-dev' as const })),
    redirects: [...registry.redirects].sort((a, b) => compare(a.from, b.from)),
    harnesses: publishedHarnesses(registry),
    benchmarks: [...registry.benchmarks].sort(byId),
  };
}

export function registryCounts(registry: Registry, projection: ReturnType<typeof registryProjection>) {
  return {
    records_used: Object.values(projection).reduce((total, rows) => total + rows.length, 0),
    records_skipped: registry.harnesses.length - projection.harnesses.length,
  };
}

/** A trusted published projection may only be extended while awaiting refresh. */
export function extendsRegistry(previous: Registry, next: Registry): boolean {
  const before = registryProjection(previous);
  const after = registryProjection(next);
  function contains<T>(old: readonly T[], current: readonly T[], key: (row: T) => string, equal: (before: T, after: T) => boolean = isDeepStrictEqual): boolean {
    const byKey = new Map(current.map(row => [key(row), row]));
    return old.every(row => {
      const present = byKey.get(key(row));
      return present !== undefined && equal(row, present);
    });
  }
  const id = (row: { id: string }) => row.id;
  function sameWithAdditiveAliases<T extends { aliases: string[] }>({ aliases, ...row }: T, { aliases: current, ...present }: T) {
    return aliases.every(alias => current.includes(alias)) && isDeepStrictEqual(row, present);
  }
  return contains(before.labs, after.labs, id) &&
    contains(before.models, after.models, id, sameWithAdditiveAliases) &&
    contains(before.redirects, after.redirects, row => row.from) &&
    contains(before.harnesses, after.harnesses, id, sameWithAdditiveAliases) &&
    contains(before.benchmarks, after.benchmarks, id);
}

const enumStrings = new Set<string>(Object.values(ENUMS).flatMap(values => Array.from(values).filter(v => typeof v === 'string')));
const urls = new Set<string>(URLS);

export function checkSnapshotRegistry(input: unknown, registry: Registry, revision: Revision): Snapshot {
  let snapshot: Snapshot;
  try {
    snapshot = parseSnapshot(input);
  } catch {
    fail('snapshot_schema');
  }
  const expected = registryProjection(registry);
  const actual = {
    labs: snapshot.labs,
    models: snapshot.models.map(({ id, lab, aliases, source }) => ({ id, lab, aliases, source })),
    redirects: snapshot.redirects,
    harnesses: snapshot.harnesses,
    benchmarks: snapshot.benchmarks,
  };
  const sources = snapshot.sources.map(({ id, url, licence }) => ({ id, url, licence }));
  const registrySource = snapshot.sources.find(row => row.id === 'registry');
  if (!isDeepStrictEqual(actual, expected) || !isDeepStrictEqual(sources, sourceDefinitions) ||
      registrySource === undefined || registrySource.revision !== revision ||
      !isDeepStrictEqual({
        records_used: registrySource.records_used, records_skipped: registrySource.records_skipped,
      }, registryCounts(registry, expected))) fail('snapshot_registry');

  const labs = new Set(registry.labs.map(row => row.id));
  const models = modelNames(registry);
  const harnesses = new Set(expected.harnesses.flatMap(({ id, aliases }) => [id, ...aliases]));
  const benchmarks = new Set(registry.benchmarks.map(row => row.id));
  const pending: unknown[] = [snapshot];
  while (pending.length !== 0) {
    const value = pending.pop();
    if (typeof value === 'string') {
      if (!labs.has(value) && !models.has(value) && !harnesses.has(value) && !benchmarks.has(value) &&
          !enumStrings.has(value) && !urls.has(value) &&
          ![IsoDate, PartialDate, Version, Revision, CatalogVersion].some(schema => schema.safeParse(value).success)) {
        fail('snapshot_registry');
      }
    } else if (value !== null && typeof value === 'object') {
      for (const child of Object.values(value)) pending.push(child);
    }
  }
  return snapshot;
}

export const byId = (a: { id: string }, b: { id: string }): number => compare(a.id, b.id);

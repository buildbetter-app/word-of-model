import { parseSnapshot } from '@wom/catalog';
import {
  Benchmark, CatalogVersion, ENUMS, Harness, IsoDate, LabId, ModelId, PartialDate,
  ProviderKey, Redirect, Revision, URLS, UpstreamKey, Version, splitModelId,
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

const enumStrings = new Set<string>(Object.values(ENUMS).flatMap(values => Array.from(values).filter(v => typeof v === 'string')));
const urls = new Set<string>(URLS);

/** The check accepts a previous snapshot while new identities await their first refresh. */
export function checkSnapshotRegistry(input: unknown, registry: Registry): Snapshot {
  let snapshot: Snapshot;
  try {
    snapshot = parseSnapshot(input);
  } catch {
    fail('snapshot_schema');
  }
  const labs = new Set(registry.labs.map(row => row.id));
  const models = modelNames(registry);
  const harnesses = new Set(registry.harnesses.flatMap(({ id, aliases }) => [id, ...aliases]));
  const benchmarks = new Set(registry.benchmarks.map(row => row.id));
  const mustBelong = (items: string[], known: ReadonlySet<string>) => {
    if (items.some(item => !known.has(item))) fail('snapshot_registry');
  };
  // Do not let a date-, version- or enum-shaped id pass by the leaf test alone.
  mustBelong(snapshot.labs.map(row => row.id), labs);
  const approvedModels = new Map(registry.models.map(row => [row.id, new Set(row.aliases)]));
  const approvedRedirects = new Map(registry.redirects.map(row => [row.from, row.to]));
  const approvedHarnesses = new Map(publishedHarnesses(registry).map(row => [row.id, new Set(row.aliases)]));
  for (const row of snapshot.models) {
    const aliases = approvedModels.get(row.id);
    if (aliases === undefined) fail('snapshot_registry');
    mustBelong(row.aliases, aliases);
  }
  for (const row of snapshot.redirects) {
    if (approvedRedirects.get(row.from) !== row.to) fail('snapshot_registry');
  }
  for (const row of snapshot.harnesses) {
    const aliases = approvedHarnesses.get(row.id);
    if (aliases === undefined) fail('snapshot_registry');
    mustBelong(row.aliases, aliases);
  }
  mustBelong(snapshot.benchmarks.map(row => row.id), benchmarks);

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

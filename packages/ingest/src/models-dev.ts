import type { ProposalFlag } from '@wom/contract';
import {
  MODALITIES, ModelId, ModelSlug, PartialDate, SET_EFFORTS, TOKENS_MAX, USD_PER_MTOK_MAX,
  USD_SIGNIFICANT_DIGITS, splitModelId,
} from '@wom/contract';
import type { Model, ModelStatus, Snapshot } from '@wom/contract';
import type { Registry } from './registry.ts';
import { Audit, compare, decodeJson, fail, forbiddenKey, object, own } from './shared.ts';

type Raw = Record<string, unknown>;
type Listing = { key: string; rawKey: string; canonical: string | null; facts: Raw };
export type Acknowledgement = { id: ModelId; fields: string[] };
export type ModelImport = {
  models: Model[];
  audit: Audit;
  unknownStatus: ModelId[];
  acknowledgements: Acknowledgement[];
};
export type Candidate = { id: ModelId; aliases: ModelId[]; flags: ProposalFlag[] };

export function decodeModelFeed(bytes: Uint8Array): Raw {
  try {
    const data = object(decodeJson(bytes));
    if (data !== null) return data;
  } catch { /* lexical failures must not leak the input */ }
  fail('models_json');
}

function guardKeys(value: Raw): void {
  const pending: object[] = [value];
  while (pending.length > 0) {
    const row = pending.pop() as Record<string, unknown>;
    for (const key of Object.keys(row)) {
      if (forbiddenKey(key)) fail('models_forbidden_key');
      const child = row[key];
      if (child !== null && typeof child === 'object') pending.push(child);
    }
  }
}

function providerListings(feed: unknown, registry: Registry, audit: Audit): Map<string, Listing[]> {
  const payload = object(feed);
  if (payload === null) fail('models_json');
  guardKeys(payload);
  const byLab = new Map<string, Listing[]>();
  for (const lab of registry.labs) {
    const block = object(own(object(own(payload, lab.models_dev_provider)), 'models'));
    if (block === null) fail('models_provider');
    const listings: Listing[] = [];
    for (const [rawKey, input] of Object.entries(block)) {
      const facts = object(input);
      if (facts === null) {
        audit.skip('invalid_listing', rawKey);
        continue;
      }
      const key = rawKey.toLowerCase();
      const rawCanonical = own(facts, 'canonical_model_id');
      const canonical = typeof rawCanonical === 'string' ? rawCanonical.toLowerCase() : null;
      listings.push({ key, rawKey, canonical, facts });
    }
    listings.sort((a, b) => compare(a.key, b.key) || compare(a.rawKey, b.rawKey));
    byLab.set(lab.id, listings);
  }
  return byLab;
}

function factsListing(listings: readonly Listing[], id: ModelId, slug: string): Listing | undefined {
  const lab = id.split('/')[0];
  return listings.find(row => row.key === slug && (row.canonical === null || row.canonical.split('/')[0] === lab))
    ?? listings.find(row => row.canonical === id);
}

function isChat(listing: Listing): boolean {
  const type = own(listing.facts, 'type');
  return type === undefined || type === 'chat';
}

function skipNonChat(listing: Listing, audit: Audit): void {
  audit.skip('not_chat', listing.rawKey);
  audit.detail('not_chat', own(listing.facts, 'type'));
}

export function proposeModels(feed: unknown, registry: Registry): { candidates: Candidate[]; audit: Audit } {
  const audit = new Audit();
  const listings = providerListings(feed, registry, audit);
  const known = new Set([...registry.models.flatMap(({ id, aliases }) => [id, ...aliases]), ...registry.redirects.map(row => row.from)]);
  const byId = new Map<ModelId, Set<ModelId>>();
  for (const [lab, rows] of listings) {
    for (const row of rows) {
      if (!isChat(row)) {
        skipNonChat(row, audit);
        continue;
      }
      if (!ModelSlug.safeParse(row.key).success) {
        audit.skip('invalid_listing_slug', row.rawKey);
        continue;
      }
      const rawCanonical = own(row.facts, 'canonical_model_id');
      const id = rawCanonical === undefined ? `${lab}/${row.key}` : row.canonical;
      if (id === null || splitModelId(id)?.lab !== lab) {
        audit.skip('rehosted_or_invalid_canonical_id', row.rawKey);
        audit.detail('rehosted_or_invalid_canonical_id', rawCanonical);
        continue;
      }
      if (!ModelId.safeParse(id).success) {
        audit.skip('invalid_canonical_id', rawCanonical);
        continue;
      }
      const aliases = byId.get(id) ?? new Set<ModelId>();
      const keyId = `${lab}/${row.key}`;
      if (keyId !== id) aliases.add(keyId);
      byId.set(id, aliases);
    }
  }
  const candidates: Candidate[] = [];
  for (const [id, aliases] of byId) {
    if (known.has(id)) continue;
    const parts = splitModelId(id);
    if (parts === null) fail('internal');
    const candidate: Candidate = {
      id, aliases: [...aliases].filter(alias => !known.has(alias) && !byId.has(alias)).sort(compare), flags: [],
    };
    if (!/\d/.test(parts.slug)) candidate.flags.push('no_digit');
    const listing = factsListing(listings.get(parts.lab)?.filter(isChat) ?? [], id, parts.slug);
    if (own(listing?.facts ?? null, 'status') === 'deprecated') candidate.flags.push('deprecated');
    if (!/[._-]/.test(parts.slug)) candidate.flags.push('single_segment');
    candidates.push(candidate);
  }
  candidates.sort((a, b) => compare(a.id, b.id));
  return { candidates, audit };
}

function modelStatus(facts: Raw): ModelStatus | null {
  switch (own(facts, 'status')) {
    case undefined: return 'active';
    case 'alpha': case 'beta': return 'beta';
    case 'deprecated': return 'deprecated';
    default: return null;
  }
}

function date(value: unknown, yearAllowed: boolean, audit: Audit): string | null {
  if (value === undefined) return null;
  const parsed = PartialDate.safeParse(value);
  if (!parsed.success || (!yearAllowed && parsed.data.length === 4)) {
    audit.warn('invalid_date', value);
    return null;
  }
  return parsed.data.split('-').map((part, i) => String(Number(part)).padStart(i === 0 ? 4 : 2, '0')).join('-');
}

function tokens(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= TOKENS_MAX ? value : null;
}

function price(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= USD_PER_MTOK_MAX
    ? Number(value.toPrecision(USD_SIGNIFICANT_DIGITS)) : null;
}

function toModel(id: ModelId, lab: string, aliases: ModelId[], facts: Raw, status: ModelStatus, audit: Audit): Model {
  const limit = object(own(facts, 'limit'));
  const cost = object(own(facts, 'cost'));
  const numeric = (row: Raw | null, field: string, read: (value: unknown) => number | null, reason: string) => {
    const input = own(row, field);
    const value = read(input);
    if (input !== undefined && input !== null && value === null) audit.warn(reason, input);
    return value;
  };
  const boolean = (field: string) => {
    const input = own(facts, field);
    if (input !== undefined && typeof input !== 'boolean') audit.warn('invalid_boolean', input);
    return input === true;
  };
  const input = own(object(own(facts, 'modalities')), 'input');
  if (Array.isArray(input)) {
    for (const value of input) if (!MODALITIES.some(known => known === value)) audit.warn('unknown_modality', value);
  } else if (input !== undefined) {
    audit.warn('invalid_modalities', input);
  }
  const options = own(facts, 'reasoning_options');
  const effortValues = new Set<unknown>();
  if (Array.isArray(options)) {
    for (const item of options) {
      const option = object(item);
      if (own(option, 'type') !== 'effort') continue;
      const values = own(option, 'values');
      if (!Array.isArray(values)) continue;
      for (const value of values) {
        if (SET_EFFORTS.some(known => known === value)) effortValues.add(value);
        else audit.warn('unknown_effort', value);
      }
    }
  } else if (options !== undefined) {
    audit.warn('invalid_reasoning_options', options);
  }
  return {
    id, lab, aliases, status,
    release_date: date(own(facts, 'release_date'), false, audit),
    knowledge_cutoff: date(own(facts, 'knowledge'), true, audit),
    context_tokens: numeric(limit, 'context', tokens, 'invalid_token_limit'),
    max_output_tokens: numeric(limit, 'output', tokens, 'invalid_token_limit'),
    input_modalities: MODALITIES.filter(value => Array.isArray(input) && input.includes(value)),
    reasoning: boolean('reasoning'),
    efforts: SET_EFFORTS.filter(value => effortValues.has(value)),
    tool_call: boolean('tool_call'),
    open_weights: boolean('open_weights'),
    usd_per_mtok: {
      input: numeric(cost, 'input', price, 'invalid_price'), output: numeric(cost, 'output', price, 'invalid_price'),
      cache_read: numeric(cost, 'cache_read', price, 'invalid_price'), cache_write: numeric(cost, 'cache_write', price, 'invalid_price'),
    },
    source: 'models-dev',
  };
}

function acknowledgement(previous: Model, model: Model): Acknowledgement | null {
  const fields: string[] = [];
  const change = (name: string, old: number | null, next: number | null) => {
    if (old !== null && next !== null && Math.max(old, next) > 2 * Math.min(old, next)) fields.push(name);
  };
  change('context_tokens', previous.context_tokens, model.context_tokens);
  change('max_output_tokens', previous.max_output_tokens, model.max_output_tokens);
  for (const name of ['input', 'output', 'cache_read', 'cache_write'] as const) {
    change(`usd_per_mtok.${name}`, previous.usd_per_mtok[name], model.usd_per_mtok[name]);
  }
  if (model.status !== previous.status && (model.status === 'deprecated' || model.status === 'withdrawn')) fields.push('status');
  return fields.length === 0 ? null : { id: model.id, fields };
}

export function collectModelFacts(feed: unknown, registry: Registry, previous: Snapshot): ModelImport {
  const audit = new Audit();
  const byLab = providerListings(feed, registry, audit);
  const previousModels = new Map(previous.models.map(row => [row.id, row]));
  const models: Model[] = [];
  const unknownStatus: ModelId[] = [];
  const acknowledgements: Acknowledgement[] = [];
  const selected = new Set<Listing>();
  let withdrawn = 0;
  for (const { id, aliases } of registry.models) {
    const parts = splitModelId(id);
    if (parts === null) fail('internal');
    const lab = parts.lab;
    const facts = factsListing(byLab.get(lab) ?? [], id, parts.slug);
    const prior = previousModels.get(id);
    let model: Model;
    if (facts === undefined || !isChat(facts)) {
      if (prior === undefined) fail('models_missing_facts');
      model = { ...prior, aliases, status: 'withdrawn' };
      if (prior.status !== 'withdrawn') withdrawn++;
      audit.warn('no_facts_listing');
    } else {
      selected.add(facts);
      const status = modelStatus(facts.facts);
      if (status === null) {
        if (prior === undefined) fail('models_missing_previous_status');
        model = { ...prior, aliases };
        unknownStatus.push(id);
        audit.skip('unknown_status', own(facts.facts, 'status'));
      } else {
        model = toModel(id, lab, aliases, facts.facts, status, audit);
        audit.used++;
      }
    }
    models.push(model);
    if (prior !== undefined) {
      const entry = acknowledgement(prior, model);
      if (entry !== null) acknowledgements.push(entry);
    }
  }
  if (withdrawn > registry.models.length / 2) fail('models_mass_withdrawal');
  for (const listings of byLab.values()) {
    for (const row of listings) {
      if (!isChat(row)) skipNonChat(row, audit);
      else if (!selected.has(row)) audit.skip('not_selected_listing', row.rawKey);
    }
  }
  return { models, audit, unknownStatus, acknowledgements };
}

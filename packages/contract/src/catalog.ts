// Catalog entities (docs/spec.md section 3.6).
//
// These schemas check one entity at a time: keys, grammars, enums, number ranges
// and the rules a single field states (a set in enum order, never `default`).
// The rules that span entities (sorting, uniqueness, references; P1 to P7) are
// checked by `parseSnapshot` in @wom/catalog after this strict schema.
//
// The snapshot has no display name, description, family label, provider id or
// upstream URL.

import { z } from 'zod';

import {
  BenchmarkId,
  CatalogVersion,
  HarnessId,
  IsoDate,
  LabId,
  ModelId,
  PartialDate,
  Revision,
  Url,
  Version,
} from './grammar.ts';
import { TOKENS_MAX, USD_PER_MTOK_MAX, USD_SIGNIFICANT_DIGITS } from './limits.ts';
import {
  Availability,
  HarnessKind,
  Licence,
  LinkOutReason,
  Metric,
  MODALITIES,
  Modality,
  ModelStatus,
  SET_EFFORTS,
  SetEffort,
  SourceId,
  SupportEvidence,
} from './vocab.ts';

// ---------------------------------------------------------------------------
// Number and set helpers
// ---------------------------------------------------------------------------

/** A number from 0 to 100 with at most 2 decimals. */
export const Percent = z
  .number()
  .min(0)
  .max(100)
  .refine((value) => Math.round(value * 100) / 100 === value);
export type Percent = z.infer<typeof Percent>;

/** A price in US dollars per million tokens: 0 to 100000, at most 6 significant digits. */
export const UsdPerMtok = z
  .number()
  .min(0)
  .max(USD_PER_MTOK_MAX)
  .refine((value) => Number(value.toPrecision(USD_SIGNIFICANT_DIGITS)) === value);
export type UsdPerMtok = z.infer<typeof UsdPerMtok>;

/** A token count: an integer from 1 to 100000000. */
export const TokenCount = z.int().min(1).max(TOKENS_MAX);
export type TokenCount = z.infer<typeof TokenCount>;

/** A nonnegative integer within the exact JSON number range. */
export const Count = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
export type Count = z.infer<typeof Count>;

/** True when `values` are distinct members of `order` and appear in the order of `order`. */
function inEnumOrder<T extends string>(order: readonly T[], values: readonly T[]): boolean {
  let last = -1;
  for (const value of values) {
    const index = order.indexOf(value);
    if (index <= last) return false;
    last = index;
  }
  return true;
}

/** Efforts other than `default`: unique, in enum order. */
export const SetEfforts = z
  .array(SetEffort)
  .max(SET_EFFORTS.length)
  .refine((values) => inEnumOrder(SET_EFFORTS, values));

/** Modalities: unique, in enum order. */
export const Modalities = z
  .array(Modality)
  .max(MODALITIES.length)
  .refine((values) => inEnumOrder(MODALITIES, values));

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

export const Source = z.strictObject({
  id: SourceId,
  url: Url,
  licence: Licence,
  retrieved_on: IsoDate,
  revision: Revision,
  records_used: Count,
  records_skipped: Count,
});
export type Source = z.infer<typeof Source>;

export const Lab = z.strictObject({ id: LabId });
export type Lab = z.infer<typeof Lab>;

export const UsdPrices = z.strictObject({
  input: UsdPerMtok.nullable(),
  output: UsdPerMtok.nullable(),
  cache_read: UsdPerMtok.nullable(),
  cache_write: UsdPerMtok.nullable(),
});
export type UsdPrices = z.infer<typeof UsdPrices>;

export const Model = z.strictObject({
  id: ModelId,
  /** Equals the prefix of `id`. */
  lab: LabId,
  /** Sorted; each has the same lab prefix. */
  aliases: z.array(ModelId),
  status: ModelStatus,
  release_date: PartialDate.nullable(),
  knowledge_cutoff: PartialDate.nullable(),
  context_tokens: TokenCount.nullable(),
  max_output_tokens: TokenCount.nullable(),
  input_modalities: Modalities,
  reasoning: z.boolean(),
  /** Empty when the effort is not adjustable. */
  efforts: SetEfforts,
  tool_call: z.boolean(),
  open_weights: z.boolean(),
  usd_per_mtok: UsdPrices,
  source: z.literal('models-dev'),
});
export type Model = z.infer<typeof Model>;

/** One hop. `from` is not a current id or alias. */
export const Redirect = z.strictObject({ from: ModelId, to: ModelId });
export type Redirect = z.infer<typeof Redirect>;

export const Harness = z.strictObject({
  id: HarnessId,
  /** Sorted. */
  aliases: z.array(HarnessId),
  vendor: LabId.nullable(),
  kind: HarnessKind,
  source: z.literal('registry'),
});
export type Harness = z.infer<typeof Harness>;

export const Benchmark = z.strictObject({
  id: BenchmarkId,
  metric: Metric,
  higher_is_better: z.boolean(),
  url: Url,
  availability: Availability,
  /** Null exactly when `availability` is `included`. */
  link_out_reason: LinkOutReason.nullable(),
  /** Non-null exactly when `availability` is `included`. */
  source: SourceId.nullable(),
});
export type Benchmark = z.infer<typeof Benchmark>;

/** Unique on (benchmark, benchmark_version, model, harness, effort). */
export const BenchmarkResult = z.strictObject({
  benchmark: BenchmarkId,
  /** Terminal-Bench "4-1-0" becomes "4.1.0". */
  benchmark_version: Version,
  model: ModelId,
  harness: HarnessId.nullable(),
  harness_version: Version.nullable(),
  /** Never `default`. */
  effort: SetEffort.nullable(),
  metric: Metric,
  score: Percent,
  ci95_half_width: Percent.nullable(),
  trials: z.int().min(1).max(Number.MAX_SAFE_INTEGER).nullable(),
  result_date: IsoDate,
  source: SourceId,
});
export type BenchmarkResult = z.infer<typeof BenchmarkResult>;

/**
 * "This model has been observed running in this harness in a published
 * benchmark." The absence of a row means unknown, never unsupported.
 * Unique on (harness, model); derived at snapshot build from results with a
 * non-null harness.
 */
export const HarnessModelSupport = z.strictObject({
  harness: HarnessId,
  model: ModelId,
  evidence: SupportEvidence,
  /** Efforts seen for this pair. */
  efforts: SetEfforts,
  /** The benchmark of the newest observing result. */
  benchmark: BenchmarkId,
  last_result_date: IsoDate,
});
export type HarnessModelSupport = z.infer<typeof HarnessModelSupport>;

export const SNAPSHOT_SCHEMA_VERSION = 1;

export const Snapshot = z.strictObject({
  schema_version: z.literal(SNAPSHOT_SCHEMA_VERSION),
  catalog_version: CatalogVersion,
  /** Sorted by id. */
  sources: z.array(Source),
  /** Sorted by id. */
  labs: z.array(Lab),
  /** Sorted by id. */
  models: z.array(Model),
  /** Sorted by from. */
  redirects: z.array(Redirect),
  /** Sorted by id. */
  harnesses: z.array(Harness),
  /** Sorted by id. */
  benchmarks: z.array(Benchmark),
  /** Sorted by (benchmark, benchmark_version, model, harness, effort). */
  results: z.array(BenchmarkResult),
  /** Sorted by (harness, model). */
  support: z.array(HarnessModelSupport),
});
export type Snapshot = z.infer<typeof Snapshot>;

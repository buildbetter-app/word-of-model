// Operation inputs and outputs (docs/spec.md sections 3.8 and 3.9).
//
// Identifiers in `getBenchmarks`, `getReviews` and `submitReview` resolve by exact
// string only: a canonical id, an alias, or a redirect source. Loose names are
// accepted only by `lookup`.

import { z } from 'zod';

import { SERVICE_NAME } from './agent-strings.ts';
import { BenchmarkResult, Count, Harness, Model } from './catalog.ts';
import { BenchmarkId, CatalogVersion, HarnessId, IsoDate, LookupQuery, ModelId, Url, Version } from './grammar.ts';
import {
  BENCHMARKS_LIMIT_DEFAULT,
  BENCHMARKS_LIMIT_MAX,
  LOOKUP_LIMIT_DEFAULT,
  LOOKUP_LIMIT_MAX,
  MIN_GROUPS_MAX,
  MIN_GROUPS_MIN,
  OBSERVED_MAX,
  WINDOW_DAYS_DEFAULT,
} from './limits.ts';
import { Contract, ReviewInput, ReviewsOutput, SubmitOutput } from './review.ts';
import {
  DEFINITIONS,
  Effort,
  ENUMS,
  Identity,
  Kind,
  Licence,
  LinkOutReason,
  LookupStatus,
  MatchedBy,
  Registration,
  SourceId,
  TaskType,
  WindowDays,
} from './vocab.ts';
import type { DefinitionKey, EnumName, FieldName } from './vocab.ts';

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/** `limit` defaults to 5. */
export const LookupInput = z.strictObject({
  query: LookupQuery,
  kind: Kind.optional(),
  limit: z.int().min(1).max(LOOKUP_LIMIT_MAX).default(LOOKUP_LIMIT_DEFAULT),
});
/** The parsed input: `limit` is always present. */
export type LookupInput = z.output<typeof LookupInput>;

/** At least one of `model`, `harness`, `benchmark`. `limit` defaults to 20. */
export const BenchmarksInput = z
  .strictObject({
    model: ModelId.optional(),
    harness: HarnessId.optional(),
    benchmark: BenchmarkId.optional(),
    limit: z.int().min(1).max(BENCHMARKS_LIMIT_MAX).default(BENCHMARKS_LIMIT_DEFAULT),
  })
  .superRefine((input, ctx) => {
    if (input.model === undefined && input.harness === undefined && input.benchmark === undefined) {
      for (const field of ['model', 'harness', 'benchmark'] satisfies FieldName[]) ctx.addIssue({ code: 'custom', path: [field] });
    }
  });
/** The parsed input: `limit` is always present. */
export type BenchmarksInput = z.output<typeof BenchmarksInput>;

/** When `mine` is not `true`, at least one of `model`, `harness`. `window_days` defaults to 180. */
export const ReviewsInput = z
  .strictObject({
    model: ModelId.optional(),
    harness: HarnessId.optional(),
    effort: Effort.optional(),
    task_type: TaskType.optional(),
    window_days: WindowDays.default(WINDOW_DAYS_DEFAULT),
    mine: z.boolean().optional(),
  })
  .superRefine((input, ctx) => {
    if (input.mine !== true && input.model === undefined && input.harness === undefined) {
      for (const field of ['model', 'harness'] satisfies FieldName[]) ctx.addIssue({ code: 'custom', path: [field] });
    }
  });
/** The parsed input: `window_days` is always present. */
export type ReviewsInput = z.output<typeof ReviewsInput>;

// `submitReview` takes `ReviewInput` (review.ts).

// ---------------------------------------------------------------------------
// Catalog outputs
// ---------------------------------------------------------------------------

export const ModelMatch = z.strictObject({
  kind: z.literal('model'),
  matched_by: MatchedBy,
  model: Model,
  /** Rows in the snapshot for this model. */
  benchmark_results: Count,
  /** From support; newest first, then id. */
  observed_harnesses: z.array(HarnessId).max(OBSERVED_MAX),
});
export type ModelMatch = z.infer<typeof ModelMatch>;

export const HarnessMatch = z.strictObject({
  kind: z.literal('harness'),
  matched_by: MatchedBy,
  harness: Harness,
  benchmark_results: Count,
  /** Newest first, then id. */
  observed_models: z.array(ModelId).max(OBSERVED_MAX),
});
export type HarnessMatch = z.infer<typeof HarnessMatch>;

export const Match = z.discriminatedUnion('kind', [ModelMatch, HarnessMatch]);
export type Match = z.infer<typeof Match>;

/** `matches` holds exactly 1 entry when resolved, 1 to `limit` when ambiguous, none when not found. The query is never returned. */
export const LookupOutput = z
  .strictObject({
    contract: Contract,
    catalog_version: CatalogVersion,
    status: LookupStatus,
    matches: z.array(Match).max(LOOKUP_LIMIT_MAX),
    truncated: z.boolean(),
  })
  .superRefine((output, ctx) => {
    const count = output.matches.length;
    const consistent =
      output.status === 'resolved' ? count === 1 : output.status === 'ambiguous' ? count >= 1 : count === 0;
    if (!consistent) ctx.addIssue({ code: 'custom', path: ['matches'] });
  });
export type LookupOutput = z.infer<typeof LookupOutput>;

/** A benchmark result with its rank among all snapshot rows of the same benchmark and benchmark version. 1 is best. */
export const ResultRow = BenchmarkResult.extend({
  rank: z.int().min(1).max(Number.MAX_SAFE_INTEGER),
  /** How many rows that is. */
  of: z.int().min(1).max(Number.MAX_SAFE_INTEGER),
}).superRefine((row, ctx) => {
  if (row.rank > row.of) ctx.addIssue({ code: 'custom', path: ['rank'] });
});
export type ResultRow = z.infer<typeof ResultRow>;

export const LinkOut = z.strictObject({ benchmark: BenchmarkId, url: Url, reason: LinkOutReason });
export type LinkOut = z.infer<typeof LinkOut>;

export const SourceAttribution = z.strictObject({ id: SourceId, url: Url, licence: Licence, retrieved_on: IsoDate });
export type SourceAttribution = z.infer<typeof SourceAttribution>;

export const BenchmarksOutput = z.strictObject({
  contract: Contract,
  catalog_version: CatalogVersion,
  /** At most `limit`. */
  results: z.array(ResultRow).max(BENCHMARKS_LIMIT_MAX),
  link_outs: z.array(LinkOut),
  /** The sources of the rows returned. */
  sources: z.array(SourceAttribution),
  truncated: z.boolean(),
});
export type BenchmarksOutput = z.infer<typeof BenchmarksOutput>;

// ---------------------------------------------------------------------------
// Service outputs
// ---------------------------------------------------------------------------

/** The answer of `GET /healthz`. */
export const Health = z.strictObject({ ok: z.literal(true) });
export type Health = z.infer<typeof Health>;

// GitHub is reserved in Identity, not advertised by contract 1 status (section 8.3).
const IDENTITY_MODES_BY_REGISTRATION = {
  open: ['anonymous', 'invite'],
  invite: ['invite'],
  closed: [],
} as const satisfies Record<Registration, readonly Identity[]>;

export const StatusOutput = z.strictObject({
  contract: Contract,
  service: z.literal(SERVICE_NAME),
  /** The bundle version. */
  version: Version,
  catalog_version: CatalogVersion,
  registration: Registration,
  identity_modes: z.array(Identity).max(IDENTITY_MODES_BY_REGISTRATION.open.length),
  min_groups: z.int().min(MIN_GROUPS_MIN).max(MIN_GROUPS_MAX),
}).refine(({ registration, identity_modes }) => {
  const expected = IDENTITY_MODES_BY_REGISTRATION[registration];
  return identity_modes.length === expected.length && expected.every((mode, index) => mode === identity_modes[index]);
}, { path: ['identity_modes'] });
export type StatusOutput = z.infer<typeof StatusOutput>;

// ---------------------------------------------------------------------------
// The four operations
// ---------------------------------------------------------------------------

/** The input and output schema of each operation, keyed by `Backend` method. */
export const OPERATION_SCHEMAS = {
  lookup: { input: LookupInput, output: LookupOutput },
  getBenchmarks: { input: BenchmarksInput, output: BenchmarksOutput },
  getReviews: { input: ReviewsInput, output: ReviewsOutput },
  submitReview: { input: ReviewInput, output: SubmitOutput },
} as const;

// ---------------------------------------------------------------------------
// JSON Schema of the inputs, and the vocabulary
// ---------------------------------------------------------------------------

export type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };
export type JsonObject = { readonly [key: string]: Json };

/** The JSON Schema (draft 2020-12, input side) that the MCP tools advertise for a contract schema. */
export function inputJsonSchema(schema: z.ZodType): JsonObject {
  return JSON.parse(JSON.stringify(z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input' }))) as JsonObject;
}

/**
 * The input JSON Schema of each operation, keyed by `Backend` method. Treat the
 * objects as read-only; they are not frozen because a caller may hand them to a
 * library that normalises a schema in place.
 */
export const INPUT_JSON_SCHEMAS = {
  lookup: inputJsonSchema(LookupInput),
  getBenchmarks: inputJsonSchema(BenchmarksInput),
  getReviews: inputJsonSchema(ReviewsInput),
  submitReview: inputJsonSchema(ReviewInput),
} as const;

/** A schema that accepts exactly one JSON value: literals inside strict objects and fixed-length arrays. */
function exactly<T extends Json>(value: T): z.ZodType<T> {
  if (Array.isArray(value)) {
    const items = (value as readonly Json[]).map((item) => exactly(item));
    const [first, ...rest] = items;
    return (first === undefined ? z.tuple([]) : z.tuple([first, ...rest])) as unknown as z.ZodType<T>;
  }
  if (typeof value === 'object' && value !== null) {
    const shape: Record<string, z.ZodType> = {};
    for (const [key, item] of Object.entries(value as JsonObject)) shape[key] = exactly(item);
    return z.strictObject(shape) as unknown as z.ZodType<T>;
  }
  return z.literal(value as string | number | boolean | null) as unknown as z.ZodType<T>;
}

export type VocabOutput = {
  contract: 1;
  /** Every enum of section 3.3 by name. */
  enums: { readonly [Name in EnumName]: readonly string[] };
  definitions: { readonly [Key in DefinitionKey]: string };
  /** The JSON Schema of ReviewInput, draft 2020-12. */
  review_schema: JsonObject;
};

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

/**
 * The vocabulary: what `wom vocab` prints and `GET /v1/vocab` serves. Every part
 * is a contract constant, so there is exactly one valid value. It is frozen, and
 * its review schema is its own copy.
 */
export const VOCAB: VocabOutput = deepFreeze({
  contract: 1,
  enums: ENUMS,
  definitions: DEFINITIONS,
  review_schema: inputJsonSchema(ReviewInput),
});

/**
 * Accepts exactly VOCAB. Enum names and values, definitions and the review
 * schema are compared literally, so this schema holds no free string.
 */
export const VocabOutput: z.ZodType<VocabOutput> = z.strictObject({
  contract: Contract,
  enums: exactly<Json>(VOCAB.enums),
  definitions: exactly<Json>(VOCAB.definitions),
  review_schema: exactly<Json>(VOCAB.review_schema),
}) as unknown as z.ZodType<VocabOutput>;

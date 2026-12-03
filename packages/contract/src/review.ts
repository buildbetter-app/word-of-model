// Review, reporter and aggregate entities (docs/spec.md section 3.7), and the
// request and response bodies of the reporter routes (section 4.2).
//
// A review has no rating, no comment, no task description, no repository, path,
// branch, pull request, duration, cost or date field.

import { z } from 'zod';

import { REVIEW_FIELD_MEANINGS } from './agent-strings.ts';
import { Count } from './catalog.ts';
import {
  CatalogVersion,
  HarnessId,
  InviteCode,
  IsoDate,
  ModelId,
  Month,
  ReporterId,
  ReporterToken,
  ReviewId,
} from './grammar.ts';
import {
  BREAKDOWN_MAX,
  CONTRACT_VERSION,
  MAX_REVISIONS,
  MIN_GROUPS_MAX,
  MIN_GROUPS_MIN,
  REVIEW_COUNT_MAX,
  REVIEW_SET_MAX,
} from './limits.ts';
import {
  Check,
  CHECKS,
  DEFINITIONS,
  Effort,
  EFFORTS,
  Evidence,
  FAILURE_MODES,
  FailureMode,
  Finished,
  FINISHED,
  GroupsBucket,
  Identity,
  MERGE_STATES,
  MergeState,
  ReviewsBucket,
  Scope,
  Stratum,
  TASK_TYPES,
  TaskSize,
  TaskType,
  WindowDays,
} from './vocab.ts';

/**
 * Every success output of an operation and of a reporter route carries
 * `contract: 1` (section 3.13). ErrorBody, the `/healthz` body and the Snapshot
 * do not.
 */
export const Contract = z.literal(CONTRACT_VERSION);

// ---------------------------------------------------------------------------
// ReviewInput
// ---------------------------------------------------------------------------

/** The 14 fields of ReviewInput, in the order of the table in section 3.7. */
export const REVIEW_FIELDS = [
  'review_id',
  'model_id',
  'harness_id',
  'effort',
  'task_type',
  'task_size',
  'finished',
  'checks',
  'first_pass',
  'review_rounds',
  'retries',
  'redone_by_other',
  'merge_state',
  'failure_modes',
] as const;
export type ReviewField = (typeof REVIEW_FIELDS)[number];

const definitions: Readonly<Record<string, string>> = DEFINITIONS;

/**
 * The one fixed rule of section 5.2: the field's own definition when one exists,
 * then `<value>: <definition>` for each enum value that has a definition, all
 * joined with `; `. Built from DEFINITIONS only.
 */
function describeFromDefinitions(ownKey: string | null, valuePrefix: string | null, values: readonly string[]): string {
  const parts: string[] = [];
  const own = ownKey === null ? undefined : definitions[ownKey];
  if (own !== undefined) parts.push(own);
  if (valuePrefix !== null) {
    for (const value of values) {
      const definition = definitions[`${valuePrefix}.${value}`];
      if (definition !== undefined) parts.push(`${value}: ${definition}`);
    }
  }
  return parts.join('; ');
}

/**
 * The description of each ReviewInput field: the MCP parameter descriptions of
 * `submit_delegation_review`. `review_id`, `model_id` and `harness_id` use the
 * meaning text of section 3.7; every other description is built from
 * DEFINITIONS and contains no other prose.
 */
export const REVIEW_FIELD_DESCRIPTIONS = {
  review_id: REVIEW_FIELD_MEANINGS.review_id,
  model_id: REVIEW_FIELD_MEANINGS.model_id,
  harness_id: REVIEW_FIELD_MEANINGS.harness_id,
  effort: describeFromDefinitions(null, 'effort', EFFORTS),
  task_type: describeFromDefinitions(null, 'task_type', TASK_TYPES),
  task_size: describeFromDefinitions('task_size', null, []),
  finished: describeFromDefinitions(null, 'finished', FINISHED),
  checks: describeFromDefinitions('checks', 'check', CHECKS),
  first_pass: describeFromDefinitions('first_pass', null, []),
  review_rounds: describeFromDefinitions('review_rounds', null, []),
  retries: describeFromDefinitions('retries', null, []),
  redone_by_other: describeFromDefinitions('redone_by_other', null, []),
  merge_state: describeFromDefinitions(null, 'merge_state', MERGE_STATES),
  failure_modes: describeFromDefinitions(null, 'failure_mode', FAILURE_MODES),
} as const satisfies Record<ReviewField, string>;

const isUnique = (values: readonly string[]): boolean => new Set(values).size === values.length;

const describe = REVIEW_FIELD_DESCRIPTIONS;

/**
 * The body of `POST /v1/reviews`, the input of `submit_delegation_review` and
 * the content of `wom submit --file`.
 *
 * Cross-field rules, reported on both fields:
 * - R1: `first_pass` is null exactly when `checks` is empty.
 * - R2: `first_pass = true` requires `review_rounds = 0`.
 * - R3: `finished = none` requires `merge_state` in `rejected`, `not_applicable`,
 *   and `first_pass` not `true`.
 */
export const ReviewInput = z
  .strictObject({
    review_id: ReviewId.optional().describe(describe.review_id),
    model_id: ModelId.describe(describe.model_id),
    harness_id: HarnessId.describe(describe.harness_id),
    effort: Effort.describe(describe.effort),
    task_type: TaskType.describe(describe.task_type),
    task_size: TaskSize.describe(describe.task_size),
    finished: Finished.describe(describe.finished),
    checks: z
      .array(Check)
      .max(REVIEW_SET_MAX)
      .refine(isUnique)
      .meta({ description: describe.checks, uniqueItems: true }),
    first_pass: z.boolean().nullable().describe(describe.first_pass),
    review_rounds: z.int().min(0).max(REVIEW_COUNT_MAX).describe(describe.review_rounds),
    retries: z.int().min(0).max(REVIEW_COUNT_MAX).describe(describe.retries),
    redone_by_other: z.boolean().describe(describe.redone_by_other),
    merge_state: MergeState.describe(describe.merge_state),
    failure_modes: z
      .array(FailureMode)
      .max(REVIEW_SET_MAX)
      .refine(isUnique)
      .meta({ description: describe.failure_modes, uniqueItems: true }),
  })
  .superRefine((review, ctx) => {
    const flag = (...fields: ReviewField[]): void => {
      for (const field of fields) ctx.addIssue({ code: 'custom', path: [field] });
    };
    if ((review.first_pass === null) !== (review.checks.length === 0)) flag('first_pass', 'checks');
    if (review.first_pass === true && review.review_rounds !== 0) flag('first_pass', 'review_rounds');
    if (review.finished === 'none') {
      if (review.merge_state !== 'rejected' && review.merge_state !== 'not_applicable') flag('finished', 'merge_state');
      if (review.first_pass === true) flag('finished', 'first_pass');
    }
  });
export type ReviewInput = z.infer<typeof ReviewInput>;

/**
 * Derived at write time: true exactly when `finished = none` and
 * `failure_modes` is exactly `[harness_failure]`. Such a review does not count
 * against the model (section 9).
 */
export function isInfraOnly(review: Pick<ReviewInput, 'finished' | 'failure_modes'>): boolean {
  return review.finished === 'none' && review.failure_modes.length === 1 && review.failure_modes[0] === 'harness_failure';
}

// ---------------------------------------------------------------------------
// Review and reporter outputs
// ---------------------------------------------------------------------------

export const SubmitOutput = z.strictObject({
  contract: Contract,
  review_id: ReviewId,
  revision: z.int().min(1).max(MAX_REVISIONS),
  /** Which stratum this reporter's reviews count in. */
  stratum: Stratum,
  /** created_on + 30 days. */
  updatable_until: IsoDate,
  /** The service's catalog. */
  catalog_version: CatalogVersion,
  /** Set by ClientBackend; null from the service. */
  client_catalog_version: CatalogVersion.nullable(),
});
export type SubmitOutput = z.infer<typeof SubmitOutput>;

function identityMatchesStratum({ identity, stratum }: { identity: Identity; stratum: Stratum }): boolean {
  // Either stratum is possible for the reserved GitHub identity (section 8.3).
  return identity === 'github' || stratum === (identity === 'invite' ? 'trusted' : 'anonymous');
}

/** Returned only to the reporter itself. */
export const ReporterView = z.strictObject({
  contract: Contract,
  reporter_id: ReporterId,
  identity: Identity,
  stratum: Stratum,
  /** Exact count of own reviews. */
  reviews: Count,
  created_on: IsoDate,
}).refine(identityMatchesStratum, { path: ['stratum'] });
export type ReporterView = z.infer<typeof ReporterView>;

/** The body of `POST /v1/reporters`. */
export const RegisterInput = z.strictObject({ invite_code: InviteCode.optional() });
export type RegisterInput = z.infer<typeof RegisterInput>;

export const Registered = z.strictObject({
  contract: Contract,
  reporter_id: ReporterId,
  /** Shown once. */
  token: ReporterToken,
  identity: Identity,
  stratum: Stratum,
}).refine(identityMatchesStratum, { path: ['stratum'] });
export type Registered = z.infer<typeof Registered>;

/** The body of `POST /v1/reporters/me/token`: an empty object. */
export const TokenRotateInput = z.strictObject({});
export type TokenRotateInput = z.infer<typeof TokenRotateInput>;

/** The answer of `POST /v1/reporters/me/token`. The old token stops working at once. */
export const TokenRotated = z.strictObject({
  contract: Contract,
  reporter_id: ReporterId,
  token: ReporterToken,
});
export type TokenRotated = z.infer<typeof TokenRotated>;

/** The answer of `DELETE /v1/reporters/me`. */
export const ReporterDeleted = z.strictObject({
  contract: Contract,
  deleted_reviews: Count,
});
export type ReporterDeleted = z.infer<typeof ReporterDeleted>;

// ---------------------------------------------------------------------------
// Aggregates
// ---------------------------------------------------------------------------

/** 0 to 1, rounded to 2 decimals. */
export const Rate = z
  .number()
  .min(0)
  .max(1)
  .refine((value) => Math.round(value * 100) / 100 === value);
export type Rate = z.infer<typeof Rate>;

/** A mean of `review_rounds` or `retries`: 0 to 20, rounded to 1 decimal. */
export const MeanCount = z
  .number()
  .min(0)
  .max(REVIEW_COUNT_MAX)
  .refine((value) => Math.round(value * 10) / 10 === value);
export type MeanCount = z.infer<typeof MeanCount>;

/**
 * A map from some of the values of an enum to a rate: a strict object with one
 * optional key per value. It is not a record schema, because zod's record parser
 * passes over an own `__proto__` key before it checks for unknown keys, and
 * every key of every contract object must be either known or an error.
 */
function rateMap<const Keys extends readonly string[]>(keys: Keys) {
  const shape = Object.fromEntries(keys.map((key) => [key, Rate.optional()])) as {
    [Key in Keys[number]]: z.ZodOptional<typeof Rate>;
  };
  return z.strictObject(shape);
}

/** Section 9 defines every number. */
export const Stats = z.strictObject({
  finished_full_rate: Rate,
  finished_none_rate: Rate,
  /** Share with at least one check. */
  checked_rate: Rate,
  /** Among checked reviews. */
  first_pass_rate: Rate.nullable(),
  /** merged / (merged + rejected). */
  merged_rate: Rate.nullable(),
  redone_rate: Rate,
  mean_review_rounds: MeanCount,
  mean_retries: MeanCount,
  check_rates: rateMap(CHECKS),
  failure_mode_rates: rateMap(FAILURE_MODES),
  /** Share of reviews that were infra-only. */
  harness_failure_rate: Rate,
  newest_review_month: Month,
});
export type Stats = z.infer<typeof Stats>;

/**
 * One combination of model, harness, effort and task type. A null dimension is
 * not constrained.
 *
 * `stats` is null exactly when `evidence` is `none` or `insufficient`. With
 * scope `mine`, `evidence` is `own` only when at least one own review is in the
 * outcome set (section 9.4), so `own` always comes with `stats` too.
 */
export const Cell = z
  .strictObject({
    model: ModelId.nullable(),
    harness: HarnessId.nullable(),
    effort: Effort.nullable(),
    task_type: TaskType.nullable(),
    evidence: Evidence,
    /** Trusted groups with a counted review; `0` when scope is `mine`. */
    groups: GroupsBucket,
    /** Trusted reviews in the cell, or own reviews when scope is `mine`. */
    reviews: ReviewsBucket,
    /** Anonymous-stratum reviews in the cell; `0` when scope is `mine`. */
    unverified_reviews: ReviewsBucket,
    /** Exact count when scope is `mine`, else null. */
    own_reviews: Count.nullable(),
    stats: Stats.nullable(),
  })
  .superRefine((cell, ctx) => {
    const withoutStats = cell.evidence === 'none' || cell.evidence === 'insufficient';
    if (withoutStats !== (cell.stats === null)) ctx.addIssue({ code: 'custom', path: ['stats'] });
  });
export type Cell = z.infer<typeof Cell>;

/**
 * The answer of `getReviews`.
 *
 * Checked here as well as stated in section 9: `breakdown` never holds a cell
 * with evidence `none`; with scope `mine` every cell has evidence `none` or
 * `own`, `groups` and `unverified_reviews` of `0` and an exact `own_reviews`;
 * with scope `all` no cell has evidence `own` or an `own_reviews` count.
 */
export const ReviewsOutput = z
  .strictObject({
    contract: Contract,
    /** The service's catalog. */
    catalog_version: CatalogVersion,
    /** Set by ClientBackend; null from the service. */
    client_catalog_version: CatalogVersion.nullable(),
    scope: Scope,
    window_days: WindowDays,
    /** The threshold in force on this service. */
    min_groups: z.int().min(MIN_GROUPS_MIN).max(MIN_GROUPS_MAX),
    /** The filter as given. */
    summary: Cell,
    breakdown: z.array(Cell).max(BREAKDOWN_MAX),
    truncated: z.boolean(),
  })
  .superRefine((output, ctx) => {
    const check = (cell: Cell, path: PropertyKey[]): void => {
      const consistent =
        output.scope === 'mine'
          ? (cell.evidence === 'none' || cell.evidence === 'own') &&
            cell.groups === '0' &&
            cell.unverified_reviews === '0' &&
            cell.own_reviews !== null
          : cell.evidence !== 'own' && cell.own_reviews === null;
      if (!consistent) ctx.addIssue({ code: 'custom', path });
    };
    check(output.summary, ['summary']);
    output.breakdown.forEach((cell, index) => {
      check(cell, ['breakdown', index]);
      if (cell.evidence === 'none') ctx.addIssue({ code: 'custom', path: ['breakdown', index] });
    });
  });
export type ReviewsOutput = z.infer<typeof ReviewsOutput>;

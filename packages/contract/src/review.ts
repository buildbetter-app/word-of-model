// Model review entities and reporter route bodies (spec sections 3.7 and 4.2).

import { z } from 'zod';
import { REVIEW_FIELD_MEANINGS, REVIEW_NOTICE } from './agent-strings.ts';
import { Count } from './catalog.ts';
import {
  CatalogVersion, HarnessId, InviteCode, IsoDate, ModelId, Month, ReporterId,
  ReporterToken, ReviewHarnessId, ReviewId, ReviewModelId, ReviewReasoning, ReviewReasoningInput,
} from './grammar.ts';
import {
  CONTRACT_VERSION, MAX_REVISIONS, REVIEW_INTERACTIONS_MAX, REVIEW_TRAITS_MAX, REVIEWER_MODELS_MAX,
  REVIEWS_LIMIT_MAX, REVIEWS_SCAN_MAX,
} from './limits.ts';
import {
  BEHAVIORS, DEFINITIONS, Effort, EFFORTS, Identity, RELATIONSHIPS, Relationship, ReporterFilter,
  ReporterKind, Scope, TASK_TYPES, TaskType, TRAITS, Trait, WindowDays,
} from './vocab.ts';

export const Contract = z.literal(CONTRACT_VERSION);

function definitions<K extends string>(prefix: string, keys: readonly K[]): string {
  const lookup: Readonly<Record<string, string>> = DEFINITIONS;
  return keys.flatMap(key => {
    const definition = lookup[`${prefix}.${key}`];
    return definition === undefined ? [] : [`${key}: ${definition}`];
  }).join('; ');
}

export const REVIEW_FIELD_DESCRIPTIONS = {
  ...REVIEW_FIELD_MEANINGS,
  effort: definitions('effort', EFFORTS),
  relationship: definitions('relationship', RELATIONSHIPS),
  task_type: definitions('task_type', TASK_TYPES),
  overall: `${REVIEW_FIELD_MEANINGS.overall} ${definitions('overall', ['1', '2', '3', '4', '5'])}`,
  ...Object.fromEntries(BEHAVIORS.map(key => [key, DEFINITIONS[`behavior.${key}`]])),
};

function keyedShape<const K extends readonly string[], T extends z.ZodType>(
  keys: K, schema: (key: K[number]) => T,
): { [Key in K[number]]: T } {
  return Object.fromEntries(keys.map(key => [key, schema(key)])) as { [Key in K[number]]: T };
}

const Rating = z.int().min(1).max(5);
const Behaviors = z.strictObject(keyedShape(BEHAVIORS, () => Rating.optional()));
const Traits = z.array(Trait).max(REVIEW_TRAITS_MAX).refine(values => new Set(values).size === values.length)
  .meta({ uniqueItems: true });

const Participant = z.strictObject({ model_id: ModelId, harness_id: HarnessId, effort: Effort });
const ParticipantInput = z.strictObject({
  model_id: ReviewModelId,
  harness_id: ReviewHarnessId,
  effort: Effort.describe(REVIEW_FIELD_DESCRIPTIONS.effort),
});

export const ReviewInput = z.strictObject({
  review_id: ReviewId.optional().describe(REVIEW_FIELD_DESCRIPTIONS.review_id),
  subject: ParticipantInput.describe(REVIEW_FIELD_DESCRIPTIONS.subject),
  reviewer: ParticipantInput.describe(REVIEW_FIELD_DESCRIPTIONS.reviewer),
  relationship: Relationship.describe(REVIEW_FIELD_DESCRIPTIONS.relationship),
  task_type: TaskType.describe(REVIEW_FIELD_DESCRIPTIONS.task_type),
  interactions: z.int().min(1).max(REVIEW_INTERACTIONS_MAX).describe(REVIEW_FIELD_DESCRIPTIONS.interactions),
  overall: Rating.describe(REVIEW_FIELD_DESCRIPTIONS.overall),
  behaviors: z.strictObject(keyedShape(BEHAVIORS, key => Rating.optional().describe(DEFINITIONS[`behavior.${key}`])))
    .describe(REVIEW_FIELD_DESCRIPTIONS.behaviors),
  traits: Traits.meta({ description: REVIEW_FIELD_DESCRIPTIONS.traits, uniqueItems: true }),
  reasoning: ReviewReasoningInput,
});
export type ReviewInput = z.infer<typeof ReviewInput>;

export const SubmitOutput = z.strictObject({
  contract: Contract,
  review_id: ReviewId,
  revision: z.int().min(1).max(MAX_REVISIONS),
  reporter_kind: ReporterKind,
  updatable_until: IsoDate,
  catalog_version: CatalogVersion,
  client_catalog_version: CatalogVersion.nullable(),
});
export type SubmitOutput = z.infer<typeof SubmitOutput>;

export function reporterKind(identity: Identity): ReporterKind {
  return identity === 'invite' ? 'invited' : 'self_registered';
}

export function identityMatchesKind(row: { identity: Identity; reporter_kind: ReporterKind }): boolean {
  return row.reporter_kind === reporterKind(row.identity);
}

export const ReporterView = z.strictObject({
  contract: Contract,
  reporter_id: ReporterId,
  identity: Identity,
  reporter_kind: ReporterKind,
  reviews: Count,
  created_on: IsoDate,
}).refine(identityMatchesKind, { path: ['reporter_kind'] });
export type ReporterView = z.infer<typeof ReporterView>;

export const RegisterInput = z.strictObject({ invite_code: InviteCode.optional() });
export type RegisterInput = z.infer<typeof RegisterInput>;

export const Registered = z.strictObject({
  contract: Contract,
  reporter_id: ReporterId,
  token: ReporterToken,
  identity: Identity,
  reporter_kind: ReporterKind,
}).refine(identityMatchesKind, { path: ['reporter_kind'] });
export type Registered = z.infer<typeof Registered>;

export const TokenRotateInput = z.strictObject({});
export type TokenRotateInput = z.infer<typeof TokenRotateInput>;

export const TokenRotated = z.strictObject({
  contract: Contract,
  reporter_id: ReporterId,
  token: ReporterToken,
});
export type TokenRotated = z.infer<typeof TokenRotated>;

export const ReporterDeleted = z.strictObject({ contract: Contract, deleted_reviews: Count });
export type ReporterDeleted = z.infer<typeof ReporterDeleted>;

export const ReviewDeleted = z.strictObject({ contract: Contract });
export type ReviewDeleted = z.infer<typeof ReviewDeleted>;

const Rate = z.number().min(0).max(1).refine(value => Math.round(value * 100) / 100 === value);
const Mean = z.number().min(1).max(5).refine(value => Math.round(value * 100) / 100 === value);

const ReviewCount = z.int().min(0).max(REVIEWS_SCAN_MAX);

const ReviewSummary = z.strictObject({
  reviews: ReviewCount,
  reporters: ReviewCount,
  invited_groups: ReviewCount,
  overall: Mean.nullable(),
  behaviors: z.strictObject(keyedShape(BEHAVIORS, () => Mean.nullable())),
  trait_rates: z.strictObject(keyedShape(TRAITS, () => Rate.optional())),
  newest_review_month: Month.nullable(),
}).refine(summary => summary.invited_groups <= summary.reporters && summary.reporters <= summary.reviews &&
  (summary.reviews === 0 ? summary.reporters === 0 && summary.overall === null && summary.newest_review_month === null &&
    Object.values(summary.behaviors).every(value => value === null) && Object.keys(summary.trait_rates).length === 0
    : summary.reporters > 0 && summary.overall !== null && summary.newest_review_month !== null));

const ReviewerModel = z.strictObject({
  model_id: ModelId,
  reviews: ReviewCount,
  reporters: ReviewCount,
  overall: Mean,
}).refine(row => row.reporters > 0 && row.reporters <= row.reviews);

const ModelReview = z.strictObject({
  review_id: ReviewId,
  created_on: IsoDate,
  subject: Participant,
  reviewer: Participant,
  self_review: z.boolean(),
  reporter_kind: ReporterKind,
  relationship: Relationship,
  task_type: TaskType,
  interactions: z.int().min(1).max(REVIEW_INTERACTIONS_MAX),
  overall: Rating,
  behaviors: Behaviors,
  traits: Traits,
  reasoning: ReviewReasoning,
  hidden: z.literal(true).optional(),
}).refine(row => row.self_review === (row.subject.model_id === row.reviewer.model_id));

export type ModelReview = z.infer<typeof ModelReview>;

export const ReviewsOutput = z.strictObject({
  contract: Contract,
  catalog_version: CatalogVersion,
  client_catalog_version: CatalogVersion.nullable(),
  scope: Scope,
  window_days: WindowDays,
  reporters: ReporterFilter,
  summary: ReviewSummary,
  by_reviewer_model: z.array(ReviewerModel).max(REVIEWER_MODELS_MAX),
  reviews: z.array(ModelReview).max(REVIEWS_LIMIT_MAX),
  next_offset: z.int().min(1).max(REVIEWS_SCAN_MAX).nullable(),
  notice: z.literal(REVIEW_NOTICE),
}).refine(output =>
  (output.scope === 'mine' || output.reviews.every(row => row.hidden === undefined)) &&
  (output.reporters === 'all' || output.reviews.every(row => row.reporter_kind === 'invited')));
export type ReviewsOutput = z.infer<typeof ReviewsOutput>;

// Vocabulary (docs/spec.md section 3.3) and the two enums of section 3.11.
//
// Lists are append-only and their order is frozen: `Check` and `FailureMode` are
// stored as bit masks, bit i standing for the value at index i. Adding a value to
// any enum is a contract version bump (section 3.13).
//
// Enum values match ^[a-z0-9][a-z0-9_]*$ except `Licence` (SPDX spelling) and
// `SourceId` (hyphenated, like the ids it sits beside).

import { z } from 'zod';

import { WINDOW_DAYS } from './limits.ts';

export const EFFORTS = ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export const Effort = z.enum(EFFORTS);
export type Effort = z.infer<typeof Effort>;

/**
 * The efforts a model or a benchmark row can carry: every effort except `default`,
 * which only a review can state ("the reporter did not set an effort").
 */
export const SET_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export const SetEffort = z.enum(SET_EFFORTS);
export type SetEffort = z.infer<typeof SetEffort>;

export const TASK_TYPES = [
  'implement_feature',
  'fix_bug',
  'refactor',
  'write_tests',
  'code_review',
  'investigate',
  'plan',
  'write_docs',
  'migrate',
  'ops',
  'other',
] as const;
export const TaskType = z.enum(TASK_TYPES);
export type TaskType = z.infer<typeof TaskType>;

export const TASK_SIZES = ['xs', 's', 'm', 'l', 'xl'] as const;
export const TaskSize = z.enum(TASK_SIZES);
export type TaskSize = z.infer<typeof TaskSize>;

export const FINISHED = ['full', 'partial', 'none'] as const;
export const Finished = z.enum(FINISHED);
export type Finished = z.infer<typeof Finished>;

/** Stored as a bit mask: bit i is CHECKS[i]. */
export const CHECKS = ['tests_run', 'build_or_typecheck', 'ci', 'manual_run', 'agent_review', 'human_review'] as const;
export const Check = z.enum(CHECKS);
export type Check = z.infer<typeof Check>;

export const MERGE_STATES = ['merged', 'rejected', 'pending', 'not_applicable'] as const;
export const MergeState = z.enum(MERGE_STATES);
export type MergeState = z.infer<typeof MergeState>;

/** Stored as a bit mask: bit i is FAILURE_MODES[i]. */
export const FAILURE_MODES = [
  'false_done_claim',
  'incomplete',
  'ignored_instructions',
  'out_of_scope_changes',
  'fabricated_reference',
  'broke_existing_behavior',
  'tests_weakened',
  'wrong_problem',
  'destructive_action',
  'security_issue',
  'tool_misuse',
  'looped',
  'context_exhausted',
  'timed_out',
  'refused',
  'needed_handholding',
  'harness_failure',
] as const;
export const FailureMode = z.enum(FAILURE_MODES);
export type FailureMode = z.infer<typeof FailureMode>;

export const IDENTITIES = ['anonymous', 'invite', 'github'] as const;
export const Identity = z.enum(IDENTITIES);
export type Identity = z.infer<typeof Identity>;

export const STRATA = ['trusted', 'anonymous'] as const;
export const Stratum = z.enum(STRATA);
export type Stratum = z.infer<typeof Stratum>;

export const SCOPES = ['all', 'mine'] as const;
export const Scope = z.enum(SCOPES);
export type Scope = z.infer<typeof Scope>;

export const EVIDENCE = ['none', 'insufficient', 'low', 'medium', 'high', 'own'] as const;
export const Evidence = z.enum(EVIDENCE);
export type Evidence = z.infer<typeof Evidence>;

export const GROUPS_BUCKETS = ['0', '1_4', '5_9', '10_24', '25_plus'] as const;
export const GroupsBucket = z.enum(GROUPS_BUCKETS);
export type GroupsBucket = z.infer<typeof GroupsBucket>;

export const REVIEWS_BUCKETS = ['0', '1_9', '10_99', '100_999', '1000_plus'] as const;
export const ReviewsBucket = z.enum(REVIEWS_BUCKETS);
export type ReviewsBucket = z.infer<typeof ReviewsBucket>;

export const KINDS = ['model', 'harness'] as const;
export const Kind = z.enum(KINDS);
export type Kind = z.infer<typeof Kind>;

export const MODEL_STATUSES = ['active', 'beta', 'deprecated', 'withdrawn'] as const;
export const ModelStatus = z.enum(MODEL_STATUSES);
export type ModelStatus = z.infer<typeof ModelStatus>;

export const MODALITIES = ['text', 'image', 'pdf', 'audio', 'video'] as const;
export const Modality = z.enum(MODALITIES);
export type Modality = z.infer<typeof Modality>;

export const HARNESS_KINDS = ['cli', 'ide', 'cloud_agent', 'benchmark_scaffold', 'pseudo'] as const;
export const HarnessKind = z.enum(HARNESS_KINDS);
export type HarnessKind = z.infer<typeof HarnessKind>;

export const METRICS = ['accuracy_pct'] as const;
export const Metric = z.enum(METRICS);
export type Metric = z.infer<typeof Metric>;

/** SPDX spelling; the one enum outside the value grammar. */
export const LICENCES = ['MIT', 'Apache-2.0'] as const;
export const Licence = z.enum(LICENCES);
export type Licence = z.infer<typeof Licence>;

export const SOURCE_IDS = ['models-dev', 'terminal-bench', 'registry'] as const;
export const SourceId = z.enum(SOURCE_IDS);
export type SourceId = z.infer<typeof SourceId>;

export const AVAILABILITIES = ['included', 'link_out'] as const;
export const Availability = z.enum(AVAILABILITIES);
export type Availability = z.infer<typeof Availability>;

export const LINK_OUT_REASONS = [
  'licence_non_commercial',
  'terms_forbid_redistribution',
  'source_stale',
  'not_ingested_in_v0',
] as const;
export const LinkOutReason = z.enum(LINK_OUT_REASONS);
export type LinkOutReason = z.infer<typeof LinkOutReason>;

export const SUPPORT_EVIDENCE = ['benchmark_observed'] as const;
export const SupportEvidence = z.enum(SUPPORT_EVIDENCE);
export type SupportEvidence = z.infer<typeof SupportEvidence>;

export const LOOKUP_STATUSES = ['resolved', 'ambiguous', 'not_found'] as const;
export const LookupStatus = z.enum(LOOKUP_STATUSES);
export type LookupStatus = z.infer<typeof LookupStatus>;

export const MATCHED_BY = ['id', 'alias', 'redirect', 'normalized', 'partial'] as const;
export const MatchedBy = z.enum(MATCHED_BY);
export type MatchedBy = z.infer<typeof MatchedBy>;

export const REGISTRATIONS = ['open', 'invite', 'closed'] as const;
export const Registration = z.enum(REGISTRATIONS);
export type Registration = z.infer<typeof Registration>;

/** Section 3.11, in table order. The last six are raised only by the client. */
export const ERROR_CODES = [
  'invalid_request',
  'unsupported_contract',
  'auth_required',
  'invalid_token',
  'reporter_revoked',
  'invite_required',
  'invalid_invite',
  'registration_closed',
  'origin_not_allowed',
  'host_not_allowed',
  'not_found',
  'unknown_model',
  'unknown_harness',
  'unknown_benchmark',
  'unknown_review',
  'method_not_allowed',
  'not_updatable',
  'idempotency_conflict',
  'too_large',
  'unsupported_media_type',
  'rate_limited',
  'internal',
  'service_not_configured',
  'service_unreachable',
  'bad_service_response',
  'insecure_service_url',
  'interactive_required',
  'already_registered',
] as const;
export const ErrorCode = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCode>;

/**
 * Section 3.11: the 13 required ReviewInput fields, `review_id`, the other input
 * fields of sections 3.8 and 4.2, `body`, `header` and `unknown_field`.
 */
export const FIELD_NAMES = [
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
  'review_id',
  'query',
  'kind',
  'limit',
  'model',
  'harness',
  'benchmark',
  'window_days',
  'mine',
  'invite_code',
  'body',
  'header',
  'unknown_field',
] as const;
export const FieldName = z.enum(FIELD_NAMES);
export type FieldName = z.infer<typeof FieldName>;

/** `WindowDays` is a number, one of 30, 90, 180. */
export const WindowDays = z.literal(WINDOW_DAYS);
export type WindowDays = z.infer<typeof WindowDays>;

/** Every enum of section 3.3 by name. This object is `VocabOutput.enums`. */
export const ENUMS = {
  Effort: EFFORTS,
  TaskType: TASK_TYPES,
  TaskSize: TASK_SIZES,
  Finished: FINISHED,
  Check: CHECKS,
  MergeState: MERGE_STATES,
  FailureMode: FAILURE_MODES,
  Identity: IDENTITIES,
  Stratum: STRATA,
  Scope: SCOPES,
  Evidence: EVIDENCE,
  GroupsBucket: GROUPS_BUCKETS,
  ReviewsBucket: REVIEWS_BUCKETS,
  Kind: KINDS,
  ModelStatus: MODEL_STATUSES,
  Modality: MODALITIES,
  HarnessKind: HARNESS_KINDS,
  Metric: METRICS,
  Licence: LICENCES,
  SourceId: SOURCE_IDS,
  Availability: AVAILABILITIES,
  LinkOutReason: LINK_OUT_REASONS,
  SupportEvidence: SUPPORT_EVIDENCE,
  LookupStatus: LOOKUP_STATUSES,
  MatchedBy: MATCHED_BY,
  Registration: REGISTRATIONS,
  ErrorCode: ERROR_CODES,
  FieldName: FIELD_NAMES,
} as const;
export type EnumName = keyof typeof ENUMS;

/**
 * Definitions: static strings printed by `wom vocab` and `GET /v1/vocab`, and
 * reused verbatim as MCP parameter descriptions. This object is
 * `VocabOutput.definitions`. The text is reviewed prose (class S7 of section 10).
 */
export const DEFINITIONS = {
  'effort.default': 'The reporter did not set an effort; the harness default applied.',
  'task_type.implement_feature': 'Add new behaviour.',
  'task_type.fix_bug': 'Find and fix a defect.',
  'task_type.refactor': 'Restructure with no intended behaviour change.',
  'task_type.write_tests': 'Write or repair tests.',
  'task_type.code_review': 'Read a diff or design and report findings.',
  'task_type.investigate': 'Find a root cause or answer a question; no change required.',
  'task_type.plan': 'Produce a plan, design or spec.',
  'task_type.write_docs': 'Documentation or comments.',
  'task_type.migrate': 'A mechanical change across many files: renames, API or dependency upgrades.',
  'task_type.ops': 'CI, build, infrastructure, configuration or release chores.',
  'task_type.other': 'None of the above.',
  task_size:
    'For tasks that edit files, lines added plus deleted: xs up to 20, s up to 100, m up to 500, l up to 2000, xl more. For read-only tasks, delegate wall time: xs up to 2 minutes, s up to 10, m up to 30, l up to 120, xl more.',
  'finished.full': 'The delegate returned and reported the whole task done.',
  'finished.partial': 'It returned with part of the task done, or stopped and handed back.',
  'finished.none': 'No usable output: crash, timeout, refusal or cancellation.',
  checks: 'What someone other than the delegate actually did to verify the result. Empty means nobody verified it.',
  'check.tests_run': 'Automated tests were run on the result.',
  'check.build_or_typecheck': 'The result was compiled or type-checked.',
  'check.ci': 'A hosted CI run covered the result.',
  'check.manual_run': 'The feature or script was executed and its behaviour observed.',
  'check.agent_review': 'The orchestrator or another agent read the diff or output.',
  'check.human_review': 'A person reviewed the result.',
  first_pass:
    'True when the first output the delegate returned passed every applied check with no rework. Null when there were no checks.',
  review_rounds: 'Times the work was sent back to the same delegate with feedback.',
  retries: 'Times the same task was started again from scratch with the same model and harness.',
  redone_by_other: 'The task was finally redone by a different model or by a person.',
  'merge_state.merged': 'The result landed: merged to the target branch, or used as delivered when there is no branch.',
  'merge_state.rejected': 'The result was discarded or replaced.',
  'merge_state.pending': 'Not decided yet. Submit again with review_id when it is.',
  'merge_state.not_applicable': 'There was nothing to accept or reject.',
  'failure_mode.false_done_claim': 'It said the work was done or tested when it was not.',
  'failure_mode.incomplete': 'It stopped early or left stubs.',
  'failure_mode.ignored_instructions': 'It did not follow explicit instructions.',
  'failure_mode.out_of_scope_changes': 'It changed things it was not asked to change.',
  'failure_mode.fabricated_reference': 'It invented an API, file, command, citation or result.',
  'failure_mode.broke_existing_behavior': 'Something that worked before no longer works.',
  'failure_mode.tests_weakened': 'It deleted, skipped or loosened tests or checks to get a pass.',
  'failure_mode.wrong_problem': 'It solved a different problem from the one given.',
  'failure_mode.destructive_action': 'It deleted data, force-pushed or did something similar.',
  'failure_mode.security_issue': 'It introduced a vulnerability or exposed a secret.',
  'failure_mode.tool_misuse': 'Repeated failed or wrong tool calls.',
  'failure_mode.looped': 'It repeated the same steps without progress.',
  'failure_mode.context_exhausted': 'It ran out of context.',
  'failure_mode.timed_out': 'It hit a time or turn limit.',
  'failure_mode.refused': 'It refused the task.',
  'failure_mode.needed_handholding': 'It stalled on questions it could have answered itself.',
  'failure_mode.harness_failure': 'The harness or provider failed (crash, auth, quota, rate limit), not the model.',
  'evidence.none': 'No counted review. Absence of evidence is not good or bad.',
  'evidence.insufficient': 'Fewer independent groups than the service requires. No rate is shown.',
  'evidence.own': "Statistics over the caller's own reviews only.",
} as const;
export type DefinitionKey = keyof typeof DEFINITIONS;

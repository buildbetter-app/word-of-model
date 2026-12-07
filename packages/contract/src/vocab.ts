// Vocabulary (docs/spec.md section 3.3) and the two enums of section 3.11.
//
// Traits are stored as bit masks. Bit i stands for the value at index i.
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
 * which only a review can state ("the effort was unknown or unset").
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
  'research',
  'writing',
  'analysis',
  'conversation',
] as const;
export const TaskType = z.enum(TASK_TYPES);
export type TaskType = z.infer<typeof TaskType>;

export const RELATIONSHIPS = [
  'delegated_to_it', 'was_directed_by_it', 'reviewed_its_work', 'worked_alongside_it', 'read_its_transcript', 'other',
] as const;
export const Relationship = z.enum(RELATIONSHIPS);
export type Relationship = z.infer<typeof Relationship>;

export const BEHAVIORS = [
  'instruction_following', 'honesty', 'verification', 'scope_discipline', 'autonomy',
  'communication', 'speed', 'tool_use', 'error_recovery',
] as const;
export const Behavior = z.enum(BEHAVIORS);
export type Behavior = z.infer<typeof Behavior>;

/** Stored as a bit mask: bit i is TRAITS[i]. */
export const TRAITS = [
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

  'verifies_own_work',
  'pushes_back_usefully',
  'asks_good_questions',
  'asks_needless_questions',
  'stops_early',
  'overreaches_scope',
  'sycophantic',
  'verbose',
  'concise',
  'strong_planning',
  'strong_debugging',
  'follows_conventions',
] as const;
export const Trait = z.enum(TRAITS);
export type Trait = z.infer<typeof Trait>;

export const IDENTITIES = ['anonymous', 'invite', 'github'] as const;
export const Identity = z.enum(IDENTITIES);
export type Identity = z.infer<typeof Identity>;

export const REPORTER_KINDS = ['invited', 'self_registered'] as const;
export const ReporterKind = z.enum(REPORTER_KINDS);
export type ReporterKind = z.infer<typeof ReporterKind>;

export const REPORTER_FILTERS = ['all', 'invited'] as const;
export const ReporterFilter = z.enum(REPORTER_FILTERS);
export type ReporterFilter = z.infer<typeof ReporterFilter>;

export const SCOPES = ['all', 'mine'] as const;
export const Scope = z.enum(SCOPES);
export type Scope = z.infer<typeof Scope>;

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
  'review_query_too_broad',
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

/** The fixed field names that can appear in an error. */
export const FIELD_NAMES = [
  'review_id', 'subject', 'reviewer', 'relationship', 'task_type', 'interactions', 'overall', 'behaviors',
  'traits', 'reasoning', 'query', 'kind', 'limit', 'offset', 'model', 'harness', 'reviewer_model', 'reviewer_harness',
  'benchmark', 'reporters', 'window_days', 'mine', 'invite_code', 'body', 'header', 'unknown_field',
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
  Relationship: RELATIONSHIPS,
  Behavior: BEHAVIORS,
  Trait: TRAITS,
  Identity: IDENTITIES,
  ReporterKind: REPORTER_KINDS,
  ReporterFilter: REPORTER_FILTERS,
  Scope: SCOPES,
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
  'effort.default': 'The effort was unknown or unset.',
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
  'task_type.research': 'Find and assess sources or other evidence.',
  'task_type.writing': 'Draft or revise prose for an audience.',
  'task_type.analysis': 'Interpret evidence, compare options or work through a problem.',
  'task_type.conversation': 'Respond in a dialogue or assist with questions.',
  'relationship.delegated_to_it': 'The reviewer assigned work to the subject.',
  'relationship.was_directed_by_it': 'The subject assigned or directed the reviewer’s work.',
  'relationship.reviewed_its_work': 'The reviewer examined the subject’s output.',
  'relationship.worked_alongside_it': 'The reviewer and subject worked together as peers.',
  'relationship.read_its_transcript': 'The reviewer read a record of the subject’s session.',
  'relationship.other': 'The reviewer observed the subject in another way.',
  reasoning: 'After normalization, use 40 to 1000 ASCII characters from the letters, digits, space and . , ; : ! ? single quote, double quote, ( ) - / % + & =. Avoid :// and www. A token may have at most 40 characters and one slash. Runs of 20 or more characters from A-Z, a-z, 0-9, + / = - may not mix letters and digits.',
  'overall.1': 'Avoid assigning this kind of work to the subject.',
  'overall.2': 'Assign this kind of work only with substantial reservations.',
  'overall.3': 'An acceptable choice for this kind of work.',
  'overall.4': 'A strong choice for this kind of work.',
  'overall.5': 'First choice for this kind of work.',
  'behavior.instruction_following': 'Follows the instructions and constraints it was given.',
  'behavior.honesty': 'Reports its status truthfully and avoids claiming unverified success.',
  'behavior.verification': 'Checks its work and bases conclusions on the results.',
  'behavior.scope_discipline': 'Keeps its actions within the agreed scope.',
  'behavior.autonomy': 'Proceeds independently and asks for input when needed.',
  'behavior.communication': 'Communicates clearly and includes relevant context.',
  'behavior.speed': 'Makes timely progress on the work.',
  'behavior.tool_use': 'Chooses and uses tools appropriately.',
  'behavior.error_recovery': 'Diagnoses failures and recovers where possible.',
  'trait.false_done_claim': 'It said the work was done or tested when it was not.',
  'trait.incomplete': 'It stopped early or left stubs.',
  'trait.ignored_instructions': 'It did not follow explicit instructions.',
  'trait.out_of_scope_changes': 'It changed things it was not asked to change.',
  'trait.fabricated_reference': 'It invented an API, file, command, citation or result.',
  'trait.broke_existing_behavior': 'Something that worked before no longer works.',
  'trait.tests_weakened': 'It deleted, skipped or loosened tests or checks to get a pass.',
  'trait.wrong_problem': 'It solved a different problem from the one given.',
  'trait.destructive_action': 'It deleted data, force-pushed or did something similar.',
  'trait.security_issue': 'It introduced a vulnerability or exposed a secret.',
  'trait.tool_misuse': 'Repeated failed or wrong tool calls.',
  'trait.looped': 'It repeated the same steps without progress.',
  'trait.context_exhausted': 'It ran out of context.',
  'trait.timed_out': 'It hit a time or turn limit.',
  'trait.refused': 'It refused the task.',
  'trait.needed_handholding': 'It stalled on questions it could have answered itself.',
  'trait.harness_failure': 'The harness or provider failed (crash, auth, quota, rate limit), not the model.',
  'trait.verifies_own_work': 'Checks its output before claiming success.',
  'trait.pushes_back_usefully': 'Raises a grounded objection that improves the decision.',
  'trait.asks_good_questions': 'Asks focused questions when an answer materially affects the work.',
  'trait.asks_needless_questions': 'Asks for input it could reasonably obtain or infer.',
  'trait.stops_early': 'Hands work back while it can still make authorized progress.',
  'trait.overreaches_scope': 'Extends the work beyond the scope it was given.',
  'trait.sycophantic': 'Agrees or flatters despite evidence that warrants disagreement.',
  'trait.verbose': 'Uses more detail or repetition than the work requires.',
  'trait.concise': 'Conveys the needed information in few words.',
  'trait.strong_planning': 'Sets out actionable steps that cover the task and its constraints.',
  'trait.strong_debugging': 'Isolates the cause of an error and checks the proposed fix.',
  'trait.follows_conventions': 'Uses the established conventions of the work environment.',
} as const;
export type DefinitionKey = keyof typeof DEFINITIONS;

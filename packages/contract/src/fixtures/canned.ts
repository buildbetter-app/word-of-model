// The fixture snapshot, one valid example of every output type, and a canned
// backend (docs/spec.md section 3.14). Everything here is synthetic. It exists
// so that the slices can develop against the contract before the real catalog
// and service land; no shipped artefact serves these values as reviews.

import fixtureJson from './snapshot.fixture.json' with { type: 'json' };

import { REVIEW_NOTICE } from '../agent-strings.ts';
import { CONTRACT_VERSION } from '../limits.ts';
import type { Backend } from '../backend.ts';
import { Snapshot } from '../catalog.ts';
import { ErrorBody, parseInput, WomError } from '../errors.ts';
import {
  BenchmarksInput,
  BenchmarksOutput,
  Health,
  LookupInput,
  LookupOutput,
  ReviewsInput,
  StatusOutput,
  VOCAB,
  VocabOutput,
} from '../ops.ts';
import {
  Registered,
  ReporterDeleted,
  ReporterView,
  ReviewInput,
  ReviewsOutput,
  SubmitOutput,
  TokenRotated,
} from '../review.ts';

/** The fixture snapshot, checked against the Snapshot schema when this module loads. */
export const FIXTURE_SNAPSHOT: Snapshot = Snapshot.parse(fixtureJson);

function need<T>(value: T | undefined): T {
  if (value === undefined) throw new WomError('internal');
  return value;
}

const catalogVersion = FIXTURE_SNAPSHOT.catalog_version;
const modelOne1 = need(FIXTURE_SNAPSHOT.models[0]);
const resultOld = need(FIXTURE_SNAPSHOT.results[0]);
const resultNew = need(FIXTURE_SNAPSHOT.results[1]);
const benchB = need(FIXTURE_SNAPSHOT.benchmarks[1]);
const sourceTerminalBench = need(FIXTURE_SNAPSHOT.sources[2]);

// Synthetic values in the shape of server-minted ones. They are assembled here
// so that no token-shaped literal sits in the source.
const SYNTHETIC_REPORTER_ID = `rep_${'0'.repeat(32)}`;
const SYNTHETIC_REVIEW_ID = `rev_${'0'.repeat(32)}`;
const SYNTHETIC_TOKEN = `wom_${'a'.repeat(64)}`;

/** `lookup` of `one-1` against the fixture: resolved, by normalised name. */
export const CANNED_LOOKUP: LookupOutput = {
  contract: CONTRACT_VERSION,
  catalog_version: catalogVersion,
  status: 'resolved',
  matches: [
    {
      kind: 'model',
      matched_by: 'normalized',
      model: modelOne1,
      benchmark_results: 2,
      observed_harnesses: ['h-one'],
    },
  ],
  truncated: false,
};

/** `getBenchmarks` for model `alpha/one-1` against the fixture. */
export const CANNED_BENCHMARKS: BenchmarksOutput = {
  contract: CONTRACT_VERSION,
  catalog_version: catalogVersion,
  results: [
    { ...resultNew, rank: 2, of: 3 },
    { ...resultOld, rank: 1, of: 1 },
  ],
  link_outs: [{ benchmark: benchB.id, url: benchB.url, reason: 'licence_non_commercial' }],
  sources: [
    {
      id: sourceTerminalBench.id,
      url: sourceTerminalBench.url,
      licence: sourceTerminalBench.licence,
      retrieved_on: sourceTerminalBench.retrieved_on,
    },
  ],
  truncated: false,
};

export const CANNED_REVIEW_INPUT: ReviewInput = {
  subject: { model_id: modelOne1.id, harness_id: 'h-one', effort: 'high' },
  reviewer: { model_id: 'beta/two-1', harness_id: 'h-two', effort: 'default' },
  relationship: 'reviewed_its_work', task_type: 'fix_bug', interactions: 2, overall: 5,
  behaviors: { honesty: 4, verification: 5 }, traits: ['verifies_own_work'],
  reasoning: 'The model checked the result independently and described a remaining uncertainty clearly.',
};

/** A public opinion of the fixture subject. */
export const CANNED_REVIEWS: ReviewsOutput = {
  contract: CONTRACT_VERSION,
  catalog_version: catalogVersion,
  client_catalog_version: null,
  scope: 'all',
  window_days: 180,
  reporters: 'all',
  summary: {
    reviews: 1, reporters: 1, invited_groups: 1, overall: 5,
    behaviors: {
      instruction_following: null, honesty: 4, verification: 5, scope_discipline: null, autonomy: null,
      communication: null, speed: null, tool_use: null, error_recovery: null,
    },
    trait_rates: { verifies_own_work: 1 },
    newest_review_month: '2026-01',
  },
  by_reviewer_model: [{ model_id: CANNED_REVIEW_INPUT.reviewer.model_id, reviews: 1, reporters: 1, overall: 5 }],
  reviews: [{
    ...CANNED_REVIEW_INPUT, review_id: SYNTHETIC_REVIEW_ID, created_on: '2026-01-01',
    self_review: false, reporter_kind: 'invited',
  }],
  next_offset: null,
  notice: REVIEW_NOTICE,
};

/** `submitReview`: a new review at revision 1. */
export const CANNED_SUBMIT: SubmitOutput = {
  contract: CONTRACT_VERSION,
  review_id: SYNTHETIC_REVIEW_ID,
  revision: 1,
  reporter_kind: 'invited',
  updatable_until: '2026-01-31',
  catalog_version: catalogVersion,
  client_catalog_version: null,
};

export const CANNED_STATUS: StatusOutput = {
  contract: CONTRACT_VERSION,
  service: 'word-of-model',
  version: '0.1.0',
  catalog_version: catalogVersion,
  registration: 'open',
  identity_modes: ['anonymous', 'invite'],
};

export const CANNED_VOCAB: VocabOutput = VOCAB;

export const CANNED_REPORTER_VIEW: ReporterView = {
  contract: CONTRACT_VERSION,
  reporter_id: SYNTHETIC_REPORTER_ID,
  identity: 'invite',
  reporter_kind: 'invited',
  reviews: 1,
  created_on: '2026-01-01',
};

export const CANNED_REGISTERED: Registered = {
  contract: CONTRACT_VERSION,
  reporter_id: SYNTHETIC_REPORTER_ID,
  token: SYNTHETIC_TOKEN,
  identity: 'invite',
  reporter_kind: 'invited',
};

export const CANNED_TOKEN_ROTATED: TokenRotated = {
  contract: CONTRACT_VERSION,
  reporter_id: SYNTHETIC_REPORTER_ID,
  token: SYNTHETIC_TOKEN,
};

export const CANNED_REPORTER_DELETED: ReporterDeleted = { contract: CONTRACT_VERSION, deleted_reviews: 1 };

export const CANNED_HEALTH: Health = { ok: true };

export const CANNED_ERROR_BODY: ErrorBody = { error: 'invalid_request', fields: ['reasoning'] };

/** Every canned output beside the schema it satisfies. */
export const CANNED_OUTPUTS = [
  { name: 'Snapshot', schema: Snapshot, value: FIXTURE_SNAPSHOT },
  { name: 'LookupOutput', schema: LookupOutput, value: CANNED_LOOKUP },
  { name: 'BenchmarksOutput', schema: BenchmarksOutput, value: CANNED_BENCHMARKS },
  { name: 'ReviewsOutput', schema: ReviewsOutput, value: CANNED_REVIEWS },
  { name: 'SubmitOutput', schema: SubmitOutput, value: CANNED_SUBMIT },
  { name: 'StatusOutput', schema: StatusOutput, value: CANNED_STATUS },
  { name: 'VocabOutput', schema: VocabOutput, value: CANNED_VOCAB },
  { name: 'ReporterView', schema: ReporterView, value: CANNED_REPORTER_VIEW },
  { name: 'Registered', schema: Registered, value: CANNED_REGISTERED },
  { name: 'TokenRotated', schema: TokenRotated, value: CANNED_TOKEN_ROTATED },
  { name: 'ReporterDeleted', schema: ReporterDeleted, value: CANNED_REPORTER_DELETED },
  { name: 'Health', schema: Health, value: CANNED_HEALTH },
  { name: 'ErrorBody', schema: ErrorBody, value: CANNED_ERROR_BODY },
] as const;

/**
 * A backend that strict-parses its input and then answers with the one canned
 * output of the operation, whatever the input was. A bad input rejects with
 * `WomError('invalid_request')`, as a real backend does. Each call returns a
 * fresh copy.
 */
export function createCannedBackend(): Backend {
  return {
    async lookup(input) {
      parseInput(LookupInput, input);
      return structuredClone(CANNED_LOOKUP);
    },
    async getBenchmarks(input) {
      parseInput(BenchmarksInput, input);
      return structuredClone(CANNED_BENCHMARKS);
    },
    async getReviews(input) {
      parseInput(ReviewsInput, input);
      return structuredClone(CANNED_REVIEWS);
    },
    async submitReview(input) {
      parseInput(ReviewInput, input);
      return structuredClone(CANNED_SUBMIT);
    },
  };
}

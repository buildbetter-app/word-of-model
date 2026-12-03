// The fixture snapshot, one valid example of every output type, and a canned
// backend (docs/spec.md section 3.14). Everything here is synthetic. It exists
// so that the slices can develop against the contract before the real catalog
// and service land; no shipped artefact serves these values as reviews.

import fixtureJson from './snapshot.fixture.json' with { type: 'json' };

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
  Stats,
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
const SYNTHETIC_REPORTER_ID = `rep_${'0'.repeat(20)}`;
const SYNTHETIC_REVIEW_ID = `rev_${'0'.repeat(20)}`;
const SYNTHETIC_TOKEN = `wom_${'A'.repeat(43)}`;

/** `lookup` of `one-1` against the fixture: resolved, by normalised name. */
export const CANNED_LOOKUP: LookupOutput = {
  contract: 1,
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
  contract: 1,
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

const cannedStats: Stats = {
  finished_full_rate: 0.9,
  finished_none_rate: 0.1,
  checked_rate: 0.9,
  first_pass_rate: 1,
  merged_rate: 0.9,
  redone_rate: 0.1,
  mean_review_rounds: 0,
  mean_retries: 0.1,
  check_rates: { tests_run: 0.9 },
  failure_mode_rates: {},
  harness_failure_rate: 0,
  newest_review_month: '2026-01',
};

/** `getReviews` for model `alpha/one-1` in harness `h-one`: enough groups for a rate, one breakdown cell. */
export const CANNED_REVIEWS: ReviewsOutput = {
  contract: 1,
  catalog_version: catalogVersion,
  client_catalog_version: null,
  scope: 'all',
  window_days: 180,
  min_groups: 5,
  summary: {
    model: modelOne1.id,
    harness: 'h-one',
    effort: null,
    task_type: null,
    evidence: 'low',
    groups: '5_9',
    reviews: '10_99',
    unverified_reviews: '1_9',
    own_reviews: null,
    stats: cannedStats,
  },
  breakdown: [
    {
      model: modelOne1.id,
      harness: 'h-one',
      effort: 'high',
      task_type: null,
      evidence: 'low',
      groups: '5_9',
      reviews: '10_99',
      unverified_reviews: '1_9',
      own_reviews: null,
      stats: cannedStats,
    },
  ],
  truncated: false,
};

/** `submitReview`: a new review at revision 1. */
export const CANNED_SUBMIT: SubmitOutput = {
  contract: 1,
  review_id: SYNTHETIC_REVIEW_ID,
  revision: 1,
  stratum: 'trusted',
  updatable_until: '2026-01-31',
  catalog_version: catalogVersion,
  client_catalog_version: null,
};

export const CANNED_STATUS: StatusOutput = {
  contract: 1,
  service: 'word-of-model',
  version: '0.1.0',
  catalog_version: catalogVersion,
  registration: 'open',
  identity_modes: ['anonymous', 'invite'],
  min_groups: 5,
};

export const CANNED_VOCAB: VocabOutput = VOCAB;

export const CANNED_REPORTER_VIEW: ReporterView = {
  contract: 1,
  reporter_id: SYNTHETIC_REPORTER_ID,
  identity: 'invite',
  stratum: 'trusted',
  reviews: 1,
  created_on: '2026-01-01',
};

export const CANNED_REGISTERED: Registered = {
  contract: 1,
  reporter_id: SYNTHETIC_REPORTER_ID,
  token: SYNTHETIC_TOKEN,
  identity: 'invite',
  stratum: 'trusted',
};

export const CANNED_TOKEN_ROTATED: TokenRotated = {
  contract: 1,
  reporter_id: SYNTHETIC_REPORTER_ID,
  token: SYNTHETIC_TOKEN,
};

export const CANNED_REPORTER_DELETED: ReporterDeleted = { contract: 1, deleted_reviews: 1 };

export const CANNED_HEALTH: Health = { ok: true };

export const CANNED_ERROR_BODY: ErrorBody = { error: 'invalid_request', fields: ['checks', 'first_pass'] };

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

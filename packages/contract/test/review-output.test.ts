import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CANNED_REVIEWS } from '../src/fixtures/index.ts';
import { REASONING_MAX_LENGTH, REVIEWER_MODELS_MAX, REVIEWS_LIMIT_MAX, REVIEWS_RESPONSE_MAX_BYTES, REVIEWS_SCAN_MAX } from '../src/limits.ts';
import { ReviewsOutput } from '../src/review.ts';
import { BEHAVIORS, TRAITS } from '../src/vocab.ts';

test('A full review page fits the response budget with maximum escaped reasoning', () => {
  const reasoning = ('"'.repeat(40) + ' ').repeat(24) + '"'.repeat(16);
  assert.equal(reasoning.length, REASONING_MAX_LENGTH);
  const modelId = (suffix: number) => `${'a'.repeat(24)}/${'b'.repeat(37)}${String(suffix).padStart(3, '0')}`;
  const harness = `${'h'.repeat(29)}-10`;
  const traits = [...TRAITS].sort((a, b) => b.length - a.length).slice(0, 8);
  const ratings = Object.fromEntries(BEHAVIORS.map(key => [key, 5]));
  const counts = { reviews: REVIEWS_SCAN_MAX, reporters: REVIEWS_SCAN_MAX, overall: 4.99 };
  const reviews = Array.from({ length: REVIEWS_LIMIT_MAX }, (_, i) => ({
    ...CANNED_REVIEWS.reviews[0],
    review_id: `rev_${String(i).padStart(32, '0')}`,
    subject: { model_id: modelId(0), harness_id: harness, effort: 'default' },
    reviewer: { model_id: modelId(i + 1), harness_id: harness, effort: 'minimal' },
    reporter_kind: 'self_registered', hidden: true, relationship: 'worked_alongside_it', task_type: 'implement_feature',
    interactions: 1000, behaviors: ratings, traits, reasoning,
  }));
  const output = ReviewsOutput.parse({
    ...CANNED_REVIEWS, catalog_version: '2026-12-07.999', client_catalog_version: '2026-12-07.999', scope: 'mine',
    summary: {
      ...CANNED_REVIEWS.summary, ...counts, invited_groups: REVIEWS_SCAN_MAX,
      trait_rates: Object.fromEntries(TRAITS.map(key => [key, 0.99])),
      behaviors: Object.fromEntries(BEHAVIORS.map(key => [key, 4.99])),
    },
    by_reviewer_model: Array.from({ length: REVIEWER_MODELS_MAX }, (_, i) => ({ model_id: modelId(i + 1), ...counts })),
    reviews, next_offset: REVIEWS_SCAN_MAX,
  });
  assert(Buffer.byteLength(JSON.stringify(output)) <= REVIEWS_RESPONSE_MAX_BYTES);
});

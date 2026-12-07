import type { Catalog } from '@wom/catalog';
import {
  BenchmarksOutput,
  LookupOutput,
  parseOutput,
  REVIEW_QUERY_FIELDS,
  ReviewsOutput,
  SubmitOutput,
  toWomError,
  WomError,
} from '@wom/contract';
import type { Backend, BenchmarksInput, LookupInput, ReviewInput, ReviewsInput } from '@wom/contract';

import type { ServiceClient } from './service-client.ts';

function modelId(catalog: Catalog, input: string): string {
  const id = catalog.resolveModel(input);
  if (id === null) throw new WomError('unknown_model');
  return id;
}

function harnessId(catalog: Catalog, input: string): string {
  const id = catalog.resolveHarness(input);
  if (id === null) throw new WomError('unknown_harness');
  return id;
}

async function operation<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw toWomError(error);
  }
}

export class ClientBackend implements Backend {
  readonly #catalog: () => Catalog;
  readonly #service: ServiceClient;

  constructor(catalog: () => Catalog, service: ServiceClient) {
    this.#catalog = catalog;
    this.#service = service;
  }

  lookup(input: LookupInput): Promise<LookupOutput> {
    return operation(() => parseOutput(LookupOutput, this.#catalog().lookup(input)));
  }

  getBenchmarks(input: BenchmarksInput): Promise<BenchmarksOutput> {
    return operation(() => parseOutput(BenchmarksOutput, this.#catalog().getBenchmarks(input)));
  }

  getReviews(input: ReviewsInput): Promise<ReviewsOutput> {
    return operation(async () => {
      this.#service.requireOrigin();
      const catalog = this.#catalog();
      const filters = {
        ...input,
        model: input.model === undefined ? undefined : modelId(catalog, input.model),
        harness: input.harness === undefined ? undefined : harnessId(catalog, input.harness),
        reviewer_model: input.reviewer_model === undefined ? undefined : modelId(catalog, input.reviewer_model),
        reviewer_harness: input.reviewer_harness === undefined ? undefined : harnessId(catalog, input.reviewer_harness),
      };
      const query = new URLSearchParams();
      for (const key of REVIEW_QUERY_FIELDS) {
        if (filters[key] !== undefined) query.set(key, String(filters[key]));
      }

      const output = await this.#service.request('/v1/reviews', ReviewsOutput, [200], {
        query, authenticated: input.mine === true,
      });

      function known({ model_id, harness_id }: ReviewInput['subject']): boolean {
        return catalog.resolveModel(model_id) === model_id && catalog.resolveHarness(harness_id) === harness_id;
      }
      const invalidRow = output.reviews.some(row =>
        !known(row.subject) || !known(row.reviewer) ||
        (filters.model !== undefined && row.subject.model_id !== filters.model) ||
        (filters.harness !== undefined && row.subject.harness_id !== filters.harness) ||
        (filters.reviewer_model !== undefined && row.reviewer.model_id !== filters.reviewer_model) ||
        (filters.reviewer_harness !== undefined && row.reviewer.harness_id !== filters.reviewer_harness) ||
        (filters.task_type !== undefined && row.task_type !== filters.task_type) ||
        (filters.relationship !== undefined && row.relationship !== filters.relationship));

      if (invalidRow || output.scope !== (input.mine === true ? 'mine' : 'all') ||
          output.reporters !== input.reporters || output.window_days !== input.window_days ||
          output.reviews.length > input.limit ||
          (output.next_offset !== null &&
            (output.reviews.length !== input.limit || output.next_offset !== input.offset + input.limit)) ||
          output.by_reviewer_model.some(row => catalog.resolveModel(row.model_id) !== row.model_id ||
            (filters.reviewer_model !== undefined && row.model_id !== filters.reviewer_model))) {
        throw new WomError('bad_service_response');
      }
      return parseOutput(ReviewsOutput, { ...output, client_catalog_version: catalog.version });
    });
  }

  submitReview(input: ReviewInput): Promise<SubmitOutput> {
    return operation(async () => {
      this.#service.requireOrigin();
      const catalog = this.#catalog();
      function participant(value: ReviewInput['subject']) {
        return { ...value, model_id: modelId(catalog, value.model_id), harness_id: harnessId(catalog, value.harness_id) };
      }
      const body = { ...input, subject: participant(input.subject), reviewer: participant(input.reviewer) };
      const output = await this.#service.request('/v1/reviews', SubmitOutput, [200, 201], {
        method: 'POST', body, authenticated: true, idempotent: true,
      });
      if (input.review_id !== undefined && input.review_id !== output.review_id) {
        throw new WomError('bad_service_response');
      }
      return parseOutput(SubmitOutput, { ...output, client_catalog_version: catalog.version });
    });
  }
}

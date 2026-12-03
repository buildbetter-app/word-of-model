import type { Catalog } from '@wom/catalog';
import {
  BenchmarksOutput,
  LookupOutput,
  parseOutput,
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
      const model = input.model === undefined ? null : modelId(catalog, input.model);
      const harness = input.harness === undefined ? null : harnessId(catalog, input.harness);
      const query = new URLSearchParams();
      if (model !== null) query.set('model', model);
      if (harness !== null) query.set('harness', harness);
      if (input.effort !== undefined) query.set('effort', input.effort);
      if (input.task_type !== undefined) query.set('task_type', input.task_type);
      if (input.mine !== undefined) query.set('mine', String(input.mine));
      query.set('window_days', String(input.window_days));

      const output = await this.#service.request('/v1/reviews', ReviewsOutput, [200], {
        query, authenticated: input.mine === true,
      });
      if (output.summary.model !== model || output.summary.harness !== harness ||
          output.scope !== (input.mine === true ? 'mine' : 'all')) {
        throw new WomError('bad_service_response');
      }
      // A breakdown may contain ids that were added after this bundle shipped.
      // Keep only canonical ids in the local snapshot (not aliases or redirects).
      const breakdown = output.breakdown.filter((cell) =>
        (cell.model === null || catalog.resolveModel(cell.model) === cell.model) &&
        (cell.harness === null || catalog.resolveHarness(cell.harness) === cell.harness));
      return parseOutput(ReviewsOutput, {
        ...output,
        client_catalog_version: catalog.version,
        breakdown,
        truncated: output.truncated || breakdown.length !== output.breakdown.length,
      });
    });
  }

  submitReview(input: ReviewInput): Promise<SubmitOutput> {
    return operation(async () => {
      this.#service.requireOrigin();
      const catalog = this.#catalog();
      const body = { ...input, model_id: modelId(catalog, input.model_id), harness_id: harnessId(catalog, input.harness_id) };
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

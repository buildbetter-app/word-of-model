// The `Backend` interface and the types that cross slice seams
// (docs/spec.md section 3.10).

import type { GroupSlug, ReporterId } from './grammar.ts';
import type { BenchmarksInput, BenchmarksOutput, LookupInput, LookupOutput, ReviewsInput } from './ops.ts';
import type { ReviewInput, ReviewsOutput, SubmitOutput } from './review.ts';
import type { Identity, ReporterKind } from './vocab.ts';

/**
 * The four operations. Every method rejects only with WomError.
 *
 * Inputs are the parsed shapes of the contract schemas, so defaults (`limit`,
 * `window_days`) are already filled in.
 */
export interface Backend {
  lookup(input: LookupInput): Promise<LookupOutput>;
  getBenchmarks(input: BenchmarksInput): Promise<BenchmarksOutput>;
  getReviews(input: ReviewsInput): Promise<ReviewsOutput>;
  submitReview(input: ReviewInput): Promise<SubmitOutput>;
}

/** The names of the four operations, in tool order. */
export const OPERATIONS = ['lookup', 'getBenchmarks', 'getReviews', 'submitReview'] as const satisfies readonly (keyof Backend)[];
export type Operation = (typeof OPERATIONS)[number];

/** An authenticated reporter, as the service passes it to a backend. */
export type Caller = { reporter_id: ReporterId; identity: Identity; reporter_kind: ReporterKind; group: GroupSlug | null };

/** What the service concluded from the `Authorization` header. */
export type AuthState = 'none' | 'valid' | 'invalid' | 'revoked';

/** The Streamable HTTP entry of @wom/mcp, as the service calls it after its own middleware. */
export type McpFetch = (request: Request, authorize: () => { caller: Caller | null; auth: AuthState }) => Promise<Response>;

// Errors (docs/spec.md section 3.11).
//
// No error on any surface carries message text, a stack, or any part of the
// request. An error is a code, optionally a list of field names from a closed
// enum, and optionally an integer.

import { z } from 'zod';

import { RETRY_AFTER_MAX_S } from './limits.ts';
import { ERROR_CODES, ErrorCode, FIELD_NAMES, FieldName } from './vocab.ts';

const RetryAfterSeconds = z.int().min(0).max(RETRY_AFTER_MAX_S);
const ErrorFields = z.array(FieldName).max(FIELD_NAMES.length).optional();

export const ErrorBody = z.discriminatedUnion('error', [
  z.strictObject({ error: z.literal('rate_limited'), fields: ErrorFields, retry_after_s: RetryAfterSeconds }),
  z.strictObject({ error: ErrorCode.exclude(['rate_limited']), fields: ErrorFields, retry_after_s: RetryAfterSeconds.optional() }),
]);
export type ErrorBody = z.infer<typeof ErrorBody>;

type WomErrorOptions = { fields?: readonly FieldName[]; retryAfterS?: number };

/**
 * The only error a `Backend` method rejects with. `message` is always the code.
 * Nothing else is attached: no cause, no request data.
 */
export class WomError extends Error {
  readonly code: ErrorCode;
  readonly fields?: FieldName[];
  readonly retryAfterS?: number;

  constructor(code: ErrorCode, options: WomErrorOptions & { retryAfterS: number });
  constructor(code: Exclude<ErrorCode, 'rate_limited'>, options?: WomErrorOptions);
  constructor(code: ErrorCode, options: WomErrorOptions = {}) {
    super(code);
    const { fields, retryAfterS } = options;
    if ((code === 'rate_limited' || retryAfterS !== undefined) && !RetryAfterSeconds.safeParse(retryAfterS).success) {
      throw new WomError('internal');
    }
    this.name = 'WomError';
    this.code = code;
    if (fields !== undefined && fields.length > 0) this.fields = sortFields(fields);
    if (retryAfterS !== undefined) this.retryAfterS = retryAfterS;
  }

  /** The body every surface sends or prints for this error. */
  toBody(): ErrorBody {
    return parseOutput(ErrorBody, {
      error: this.code,
      ...(this.fields === undefined ? {} : { fields: this.fields }),
      ...(this.retryAfterS === undefined ? {} : { retry_after_s: this.retryAfterS }),
    });
  }

  /** Rebuilds the error from a body that has already passed `ErrorBody`. */
  static fromBody(body: ErrorBody): WomError {
    const { error, fields, retry_after_s: retryAfterS } = body;
    if (retryAfterS !== undefined) return new WomError(error, { fields, retryAfterS });
    if (error === 'rate_limited') throw new WomError('internal');
    return new WomError(error, { fields });
  }
}

/** Anything that is not a WomError becomes `internal`. Nothing of the original is kept. */
export function toWomError(error: unknown): WomError {
  return error instanceof WomError ? error : new WomError('internal');
}

/** Distinct field names in the order of FIELD_NAMES. */
function sortFields(fields: readonly FieldName[]): FieldName[] {
  return FIELD_NAMES.filter((name) => fields.includes(name));
}

/** HTTP status per code. `null` marks the codes only a client raises. */
export const HTTP_STATUS = {
  invalid_request: 400,
  unsupported_contract: 400,
  auth_required: 401,
  invalid_token: 401,
  reporter_revoked: 403,
  invite_required: 403,
  invalid_invite: 403,
  registration_closed: 403,
  origin_not_allowed: 403,
  host_not_allowed: 403,
  not_found: 404,
  unknown_model: 404,
  unknown_harness: 404,
  unknown_benchmark: 404,
  unknown_review: 404,
  method_not_allowed: 405,
  not_updatable: 409,
  idempotency_conflict: 409,
  too_large: 413,
  unsupported_media_type: 415,
  rate_limited: 429,
  internal: 500,
  service_not_configured: null,
  service_unreachable: null,
  bad_service_response: null,
  insecure_service_url: null,
  interactive_required: null,
  already_registered: null,
} as const satisfies Record<ErrorCode, number | null>;

/** CLI exit code per code. A command that succeeds exits 0. */
export const EXIT_CODE = {
  invalid_request: 2,
  unsupported_contract: 4,
  auth_required: 5,
  invalid_token: 5,
  reporter_revoked: 5,
  invite_required: 5,
  invalid_invite: 5,
  registration_closed: 5,
  origin_not_allowed: 4,
  host_not_allowed: 4,
  not_found: 6,
  unknown_model: 6,
  unknown_harness: 6,
  unknown_benchmark: 6,
  unknown_review: 6,
  method_not_allowed: 4,
  not_updatable: 8,
  idempotency_conflict: 8,
  too_large: 2,
  unsupported_media_type: 2,
  rate_limited: 7,
  internal: 1,
  service_not_configured: 3,
  service_unreachable: 4,
  bad_service_response: 4,
  insecure_service_url: 2,
  interactive_required: 2,
  already_registered: 2,
} as const satisfies Record<ErrorCode, number>;

/** The codes a service can answer with: those that have an HTTP status. */
export const SERVICE_ERROR_CODES = ERROR_CODES.filter((code) => HTTP_STATUS[code] !== null);

/** The part of a zod issue this module reads. `message` and `keys` are never read: zod echoes unknown key names in both. */
export type IssueLike = { readonly code?: string | undefined; readonly path: readonly PropertyKey[] };

/**
 * Maps zod issues to field names (section 3.11).
 *
 * - An unrecognised key maps to `unknown_field`; its name is not reported.
 * - Otherwise `issue.path[0]` is used when it is one of `known`, the field names
 *   of the schema that was parsed.
 * - An issue on the value as a whole (not an object, for example) maps to `body`.
 *
 * The result has no duplicates and follows the order of FIELD_NAMES.
 */
export function fieldsFromIssues(issues: readonly IssueLike[], known: readonly FieldName[]): FieldName[] {
  const found = new Set<FieldName>();
  for (const issue of issues) {
    const head = issue.path[0];
    if (issue.code === 'unrecognized_keys') {
      found.add('unknown_field');
    } else if (head === undefined) {
      found.add('body');
    } else {
      const field = known.find((name) => name === head);
      found.add(field ?? 'unknown_field');
    }
  }
  return FIELD_NAMES.filter((name) => found.has(name));
}

/** The keys of an object schema that are field names. Empty for any other schema. */
export function fieldNamesOf(schema: z.ZodType): FieldName[] {
  const shape: unknown = (schema as { shape?: unknown }).shape;
  if (typeof shape !== 'object' || shape === null) return [];
  const keys = Object.keys(shape);
  return FIELD_NAMES.filter((name) => keys.includes(name));
}

/**
 * Strict-parses an input (a request body, a query, tool arguments, CLI flags)
 * with a contract schema. On failure it throws `WomError('invalid_request')`
 * with the field names of `fieldsFromIssues`; nothing of the value or of zod's
 * text is kept.
 */
export function parseInput<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new WomError('invalid_request', { fields: fieldsFromIssues(result.error.issues, fieldNamesOf(schema)) });
}

/**
 * Strict-parses an outgoing object with its contract schema: the egress check
 * that `respond()` builds on (sections 5.3 and 10.3). On failure it throws
 * `WomError('internal')`.
 */
export function parseOutput<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new WomError('internal');
}

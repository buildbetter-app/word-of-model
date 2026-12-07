import { randomBytes } from 'node:crypto';

import {
  CONTRACT_VERSION,
  ErrorBody,
  HTTP_STATUS,
  HTTP_TIMEOUT_MS,
  Registered,
  ReporterDeleted,
  ReviewDeleted,
  ReporterView,
  REVIEWS_RESPONSE_MAX_BYTES,
  SERVICE_RESPONSE_MAX_BYTES,
  StatusOutput,
  TokenRotated,
  WomError,
} from '@wom/contract';
import type { RegisterInput, ReviewId, Version } from '@wom/contract';
import type { ZodType } from '@wom/contract';

import type { ClientFiles } from './config.ts';

type Route = `/v1/reviews/${ReviewId}` | '/v1/status' | '/v1/reviews' | '/v1/reporters' | '/v1/reporters/me' | '/v1/reporters/me/token';

type RequestOptions = {
  method?: 'GET' | 'POST' | 'DELETE';
  query?: URLSearchParams;
  body?: object;
  authenticated?: boolean;
  // Only a submitReview call may retry. Its key and serialized body are kept
  // unchanged even if the first attempt wrote the review before losing its reply.
  idempotent?: boolean;
};

function badResponse(): never {
  throw new WomError('bad_service_response');
}

function unreachable(): never {
  throw new WomError('service_unreachable');
}

function discard(response: Response): void {
  void response.body?.cancel().catch(() => {});
}

async function responseJson(response: Response, limit: number): Promise<unknown> {
  const mediaType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (mediaType !== 'application/json' || response.body === null) {
    discard(response);
    unreachable();
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        badResponse();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size));
    return JSON.parse(text) as unknown;
  } catch {
    unreachable();
  }
}

function isNetworkFailure(error: unknown): boolean {
  // Node fetch also rejects redirects with TypeError, but the cause of a
  // refused redirect has no transport code. Never look at exception text.
  const cause = error instanceof TypeError ? error.cause : undefined;
  return cause instanceof AggregateError || (cause instanceof Error && 'code' in cause && typeof cause.code === 'string');
}

/** Only the HTTP operations use this client. It cannot address catalog routes. */
export class ServiceClient {
  readonly origin: string | null;
  readonly #version: Version;
  readonly #files: ClientFiles;

  constructor(origin: string | null, version: Version, files: ClientFiles) {
    this.origin = origin;
    this.#version = version;
    this.#files = files;
  }

  requireOrigin(): string {
    if (this.origin === null) throw new WomError('service_not_configured');
    return this.origin;
  }

  async status(): Promise<StatusOutput> {
    return this.request('/v1/status', StatusOutput, [200]);
  }

  async register(input: RegisterInput, force: boolean): Promise<Omit<Registered, 'token'>> {
    const origin = this.requireOrigin();
    const previous = this.#files.credential(origin);
    if (previous !== undefined && !force) throw new WomError('already_registered');
    const { token, ...view } = await this.request('/v1/reporters', Registered, [201], { method: 'POST', body: input });
    this.#files.setCredential(origin, { token, reporter_id: view.reporter_id });
    return view;
  }

  async whoami(): Promise<ReporterView> {
    return this.request('/v1/reporters/me', ReporterView, [200], { authenticated: true });
  }

  async rotateToken(): Promise<Omit<TokenRotated, 'token'>> {
    const origin = this.requireOrigin();
    const { token, ...view } = await this.request('/v1/reporters/me/token', TokenRotated, [200], {
      method: 'POST', authenticated: true, body: {},
    });
    this.#files.setCredential(origin, { token, reporter_id: view.reporter_id });
    return view;
  }

  async deleteReview(id: ReviewId): Promise<ReviewDeleted> {
    return this.request(`/v1/reviews/${id}`, ReviewDeleted, [200], { method: 'DELETE', authenticated: true });
  }

  async deleteReporter(): Promise<ReporterDeleted> {
    const origin = this.requireOrigin();
    const output = await this.request('/v1/reporters/me', ReporterDeleted, [200], {
      method: 'DELETE', authenticated: true,
    });
    this.#files.removeCredential(origin);
    return output;
  }

  async request<T extends object>(
    path: Route,
    schema: ZodType<T>,
    successStatuses: readonly number[],
    options: RequestOptions = {},
  ): Promise<T> {
    const origin = this.requireOrigin();
    const url = new URL(path, origin);
    if (options.query !== undefined) url.search = options.query.toString();
    const credential = options.authenticated ? this.#files.credential(origin) : undefined;
    if (options.authenticated && credential === undefined) throw new WomError('auth_required');
    const headers = new Headers({
      'Wom-Contract': String(CONTRACT_VERSION),
      'User-Agent': `wom/${this.#version}`,
    });
    if (credential !== undefined) headers.set('Authorization', `Bearer ${credential.token}`);
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (options.idempotent) headers.set('Idempotency-Key', randomBytes(24).toString('base64url'));

    const method = options.method ?? 'GET';
    const attempts = options.idempotent ? 3 : 1;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const canRetry = attempt < attempts;
      let response: Response;
      let json: unknown;
      try {
        response = await fetch(url, { method, body, headers, redirect: 'error', signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
        if (canRetry && response.status >= 500 && response.status < 600) {
          discard(response);
          continue;
        }
        const limit = method === 'GET' && path === '/v1/reviews' && response.ok
          ? REVIEWS_RESPONSE_MAX_BYTES
          : SERVICE_RESPONSE_MAX_BYTES;
        json = await responseJson(response, limit);
      } catch (error) {
        if (error instanceof WomError) throw error;
        if (canRetry && isNetworkFailure(error)) continue;
        unreachable();
      }

      if (!response.ok) {
        const error = ErrorBody.safeParse(json);
        if (!error.success || HTTP_STATUS[error.data.error] !== response.status) badResponse();
        throw WomError.fromBody(error.data);
      }
      const parsed = schema.safeParse(json);
      if (!successStatuses.includes(response.status) || !parsed.success) badResponse();
      if (credential !== undefined && 'reporter_id' in parsed.data && parsed.data.reporter_id !== credential.reporter_id) badResponse();
      return parsed.data;
    }
    return unreachable();
  }
}

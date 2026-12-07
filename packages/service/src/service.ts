import type { Catalog } from '@wom/catalog';
import {
  ANON_REGISTRATIONS_PER_DAY_GLOBAL, ANON_REGISTRATIONS_PER_PREFIX_PER_DAY, CONTRACT_VERSION, NEW_REVIEWS_PER_REPORTER_PER_DAY,
  BenchmarksOutput, IdempotencyKey, IsoDate, LookupOutput, MAX_REVISIONS, Registered, ReporterDeleted, ReporterToken,
  ReporterView, REVIEWS_CACHE_MAX_ENTRIES, REVIEW_NOTICE, ReviewDeleted, ReviewInput, ReviewsOutput, SERVICE_NAME, Snapshot, StatusOutput,
  SubmitOutput, TokenRotated, UPDATE_WINDOW_DAYS, Version, WomError,
  parseInput, parseOutput, reporterKind, toWomError,
} from '@wom/contract';
import type {
  AuthState, Backend, Caller, HarnessId, ModelId, RegisterInput, ReviewId, ReviewsInput,
} from '@wom/contract';
import type { ServiceConfig } from './config.ts';
import { ReviewAggregationBudget, ReviewsCache } from './limits.ts';
import { mintId, mintToken, sha256 } from './secrets.ts';
import type { Store } from './store/index.ts';
import type { ReviewFilter } from './store/review-queries.ts';
import { addDays, untilTomorrow, utcDay } from './time.ts';

type AuthContext = { caller: Caller | null; auth: AuthState };

export interface Service {
  authenticate(authorizationHeader: string | undefined): { caller: Caller | null; auth: AuthState };
  backendFor(ctx: { caller: Caller | null; auth: AuthState }): Backend;
}

// HTTP-only operations stay off the public Backend and Service seams.
interface Runtime {
  readonly status: StatusOutput;
  readonly snapshot: Snapshot;
  readonly monotonic: () => number;
  register(input: RegisterInput, prefix: string): Registered;
  view(caller: Caller): ReporterView;
  rotate(caller: Caller): TokenRotated;
  remove(caller: Caller): ReporterDeleted;
  removeReview(caller: Caller, review: ReviewId): ReviewDeleted;
  submit(caller: Caller, input: ReviewInput, idempotencyHeader?: string): { output: SubmitOutput; created: boolean };
}

const runtimes = new WeakMap<Service, Runtime>();
export function runtimeOf(service: Service): Runtime {
  const runtime = runtimes.get(service);
  if (!runtime) throw new WomError('internal');
  return runtime;
}

export function requireCaller(ctx: AuthContext): Caller {
  switch (ctx.auth) {
    case 'none': throw new WomError('auth_required');
    case 'invalid': throw new WomError('invalid_token');
    case 'revoked': throw new WomError('reporter_revoked');
    case 'valid':
      if (ctx.caller === null) throw new WomError('internal');
      return ctx.caller;
  }
}

function active<T extends { revoked: 0 | 1 }>(reporter: T | undefined): T {
  if (reporter === undefined) throw new WomError('invalid_token');
  if (reporter.revoked !== 0) throw new WomError('reporter_revoked');
  return reporter;
}

function bodyHash(input: ReviewInput): string {
  const sorted = { ...input, traits: [...input.traits].sort() };
  return sha256(JSON.stringify(sorted, (_key, value: unknown) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1));
  }));
}

function implementation({ catalog, store, config, version, now = () => new Date(), monotonic }: {
  catalog: Catalog; store: Store; config: ServiceConfig; version: string; now?: () => Date; monotonic?: () => number;
}): Service {
  const snapshot = parseOutput(Snapshot, catalog.snapshot);
  if (snapshot.catalog_version !== catalog.version) throw new WomError('internal');
  const modelIds = new Set(snapshot.models.map(({ id }) => id));
  const harnessIds = new Set(snapshot.harnesses.map(({ id }) => id));
  const ids = { models: JSON.stringify([...modelIds]), harnesses: JSON.stringify([...harnessIds]) };
  const status = parseOutput(StatusOutput, {
    contract: CONTRACT_VERSION, service: SERVICE_NAME, version: parseOutput(Version, version), catalog_version: catalog.version,
    registration: config.registration,
    identity_modes: config.registration === 'open' ? ['anonymous', 'invite'] : config.registration === 'invite' ? ['invite'] : [],
  });
  const origin = now().getTime() - performance.now();
  const tick = monotonic ?? (() => origin + performance.now());
  const aggregationBudget = new ReviewAggregationBudget(tick);
  const cache = new ReviewsCache<{ epoch: string; output: ReviewsOutput }>(config.reviewsCacheTtlS * 1000, REVIEWS_CACHE_MAX_ENTRIES);
  store.reconcile(snapshot.redirects);
  store.startCounterMaintenance(now);

  function model(id: string): ModelId {
    const canonical = catalog.resolveModel(id);
    if (canonical === null || !modelIds.has(canonical)) throw new WomError('unknown_model');
    return canonical;
  }
  function harness(id: string): HarnessId {
    const canonical = catalog.resolveHarness(id);
    if (canonical === null || !harnessIds.has(canonical)) throw new WomError('unknown_harness');
    return canonical;
  }
  function reviews(caller: Caller | null, input: ReviewsInput): ReviewsOutput {
    const ms = tick();
    const through = store.acceptDay(utcDay(now().getTime()));
    const { mine: _mine, window_days, ...selection } = input;
    const filter: ReviewFilter = {
      ...selection,
      model: input.model === undefined ? undefined : model(input.model),
      harness: input.harness === undefined ? undefined : harness(input.harness),
      reviewer_model: input.reviewer_model === undefined ? undefined : model(input.reviewer_model),
      reviewer_harness: input.reviewer_harness === undefined ? undefined : harness(input.reviewer_harness),
      from: addDays(through, 1 - window_days), through,
    };
    const key = JSON.stringify(filter);
    return store.read(() => {
      const epoch = store.visibilityEpoch();
      const cached = caller === null ? cache.get(key, ms) : undefined;
      if (cached?.epoch === epoch) return cached.output;
      if (caller !== null) active(store.reporter(caller.reporter_id));
      const output = aggregationBudget.run(() => parseOutput(ReviewsOutput, {
        contract: CONTRACT_VERSION, catalog_version: catalog.version, client_catalog_version: null,
        scope: caller === null ? 'all' : 'mine', window_days, reporters: filter.reporters, notice: REVIEW_NOTICE,
        ...store.queryReviews(filter, ids, caller?.reporter_id ?? null),
      }));
      if (caller === null) cache.set(key, { epoch, output }, ms);
      return output;
    });
  }

  function acceptedTime() {
    const wall = now().getTime();
    const day = store.acceptDay(utcDay(wall));
    return { day, ms: Math.max(wall, Date.parse(day)) };
  }

  const runtime: Runtime = {
    status,
    snapshot,
    monotonic: tick,
    register({ invite_code }, prefix) {
      if (config.registration === 'closed') throw new WomError('registration_closed');
      if (config.registration === 'invite' && invite_code === undefined) throw new WomError('invite_required');
      const { day, ms } = acceptedTime();
      return store.write(() => {
        const identity = invite_code === undefined ? 'anonymous' : 'invite';
        let group: string | null = null;
        if (invite_code === undefined) {
          if (!store.takeDaily(day, 'registrations_prefix', prefix, ANON_REGISTRATIONS_PER_PREFIX_PER_DAY)
            || !store.takeDaily(day, 'registrations_anon_global', '*', ANON_REGISTRATIONS_PER_DAY_GLOBAL)) {
            throw new WomError('rate_limited', { retryAfterS: untilTomorrow(ms) });
          }
        } else {
          const assigned = store.takeInvite(sha256(invite_code));
          if (assigned === undefined) throw new WomError('invalid_invite');
          group = assigned;
        }
        const reporter_id = mintId('rep');
        const token = mintToken();
        store.addReporter(reporter_id, sha256(token), identity, group, day);
        return parseOutput(Registered, { contract: CONTRACT_VERSION, reporter_id, token, identity, reporter_kind: reporterKind(identity) });
      });
    },
    view(caller) {
      const row = active(store.reporterView(caller.reporter_id));
      return {
        contract: CONTRACT_VERSION, reporter_id: row.id, identity: row.identity, reporter_kind: reporterKind(row.identity),
        reviews: row.reviews, created_on: row.created_on,
      };
    },
    rotate(caller) {
      return store.write(() => {
        const row = active(store.reporter(caller.reporter_id));
        const token = mintToken();
        store.rotateToken(row.id, sha256(token));
        return parseOutput(TokenRotated, { contract: CONTRACT_VERSION, reporter_id: row.id, token });
      });
    },
    remove(caller) {
      return store.write(() => {
        const row = active(store.reporterView(caller.reporter_id));
        store.deleteReporter(row.id);
        return parseOutput(ReporterDeleted, { contract: CONTRACT_VERSION, deleted_reviews: row.reviews });
      });
    },
    removeReview(caller, review) {
      return store.write(() => {
        active(store.reporter(caller.reporter_id));
        if (!store.deleteReview(caller.reporter_id, review)) throw new WomError('unknown_review');
        return { contract: CONTRACT_VERSION };
      });
    },
    submit(caller, input, idempotencyHeader) {
      function participant(value: ReviewInput['subject']) {
        return { ...value, model_id: model(value.model_id), harness_id: harness(value.harness_id) };
      }
      const canonical = { ...input, subject: participant(input.subject), reviewer: participant(input.reviewer) };
      const key = idempotencyHeader === undefined ? undefined : IdempotencyKey.safeParse(idempotencyHeader);
      if (key !== undefined && !key.success) throw new WomError('invalid_request', { fields: ['header'] });
      const idemHash = key === undefined ? null : sha256(`${caller.reporter_id}:${key.data}`);
      const hash = bodyHash(input);
      const { day: today, ms } = acceptedTime();
      return store.write(() => {
        const reporter = active(store.reporter(caller.reporter_id));
        const kind = reporterKind(reporter.identity);
        const result = (row: { id: string; revision: number; created_on: string }, created: boolean) => ({
          created,
          output: parseOutput(SubmitOutput, {
            contract: CONTRACT_VERSION, review_id: row.id, revision: row.revision, reporter_kind: kind,
            updatable_until: parseOutput(IsoDate, addDays(row.created_on, UPDATE_WINDOW_DAYS)),
            catalog_version: catalog.version, client_catalog_version: null,
          }),
        });
        if (idemHash !== null) {
          const previous = store.findIdempotentReview(reporter.id, idemHash);
          if (previous !== undefined) {
            if (previous.body_hash !== hash) throw new WomError('idempotency_conflict');
            return result(previous, false);
          }
        }
        const write = { input: canonical, reporter: reporter.id, today, idemHash, bodyHash: hash };
        if (input.review_id === undefined) {
          if (!store.takeDaily(today, 'reviews_reporter', reporter.id, NEW_REVIEWS_PER_REPORTER_PER_DAY)
              || (kind === 'self_registered' && !store.takeDaily(today, 'reviews_anon_global', '*', config.anonDailyReviewCap))) {
            throw new WomError('rate_limited', { retryAfterS: untilTomorrow(ms) });
          }
          return result(store.insertReview(mintId('rev'), write), true);
        }
        const existing = store.findOwnedReview(reporter.id, input.review_id);
        if (existing === undefined) throw new WomError('unknown_review');
        if (existing.revision >= MAX_REVISIONS || addDays(existing.created_on, UPDATE_WINDOW_DAYS) < today) {
          throw new WomError('not_updatable');
        }
        return result(store.replaceReview(existing.id, write), false);
      });
    },
  };

  function checked<T>(run: () => T): T {
    try { return run(); } catch (error) { throw toWomError(error); }
  }
  const service: Service = {
    authenticate(authorizationHeader) {
      if (authorizationHeader === undefined) return { caller: null, auth: 'none' };
      const token = ReporterToken.safeParse(/^Bearer +(\S+)$/i.exec(authorizationHeader)?.[1]);
      if (!token.success) return { caller: null, auth: 'invalid' };
      return checked(() => {
        const row = store.reporterForToken(sha256(token.data));
        if (row === undefined) return { caller: null, auth: 'invalid' };
        if (row.revoked !== 0) return { caller: null, auth: 'revoked' };
        return { caller: { reporter_id: row.id, identity: row.identity, reporter_kind: reporterKind(row.identity), group: row.group_slug }, auth: 'valid' };
      });
    },
    backendFor(ctx) {
      return {
        async lookup(input) { return checked(() => parseOutput(LookupOutput, catalog.lookup(input))); },
        async getBenchmarks(input) { return checked(() => parseOutput(BenchmarksOutput, catalog.getBenchmarks(input))); },
        async getReviews(input) {
          return checked(() => reviews(input.mine === true ? requireCaller(ctx) : null, input));
        },
        async submitReview(input) {
          return checked(() => runtime.submit(requireCaller(ctx), parseInput(ReviewInput, input)).output);
        },
      };
    },
  };
  runtimes.set(service, runtime);
  return service;
}

export function createService(o: {
  catalog: Catalog;
  store: Store;
  config: ServiceConfig;
  version: string;
  now?: () => Date;
  monotonic?: () => number;
}): Service {
  try { return implementation(o); } catch { throw new WomError('internal'); }
}

import { REVIEWS_AGGREGATION_BUDGET_MS, WomError } from '@wom/contract';
import { MINUTE_MS, retryAfter, windowEnd } from './time.ts';

const MAX_PREFIXES = 50_000;

export class PrefixLimit {
  readonly #max: number;
  readonly #period: number;
  readonly #counts = new Map<string, number>();
  #end = 0;

  constructor(max: number, period: number, overflow: 'clear' | 'block-new' = 'clear') {
    this.#max = max;
    this.#period = period;
    this.#overflow = overflow;
  }

  readonly #overflow: 'clear' | 'block-new';

  check(prefix: string, ms: number): void {
    const end = windowEnd(ms, this.#period);
    if (end !== this.#end) {
      this.#counts.clear();
      this.#end = end;
    }
    const count = this.#counts.get(prefix);
    if ((count ?? 0) >= this.#max || (count === undefined && this.#overflow === 'block-new' && this.#counts.size >= MAX_PREFIXES)) {
      throw new WomError('rate_limited', { retryAfterS: retryAfter(ms, end) });
    }
  }

  record(prefix: string, ms: number): void {
    this.check(prefix, ms);
    if (!this.#counts.has(prefix) && this.#counts.size >= MAX_PREFIXES) this.#counts.clear();
    this.#counts.set(prefix, (this.#counts.get(prefix) ?? 0) + 1);
  }
}

export class ReviewAggregationBudget {
  readonly #monotonic: () => number;
  #end = 0;
  #spent = 0;

  constructor(monotonic: () => number) {
    this.#monotonic = monotonic;
  }

  run<T>(aggregate: () => T): T {
    const start = this.#monotonic();
    const end = windowEnd(start, MINUTE_MS);
    if (end !== this.#end) {
      this.#end = end;
      this.#spent = 0;
    }
    if (this.#spent >= REVIEWS_AGGREGATION_BUDGET_MS) {
      throw new WomError('rate_limited', { retryAfterS: retryAfter(start, end) });
    }

    try {
      return aggregate();
    } finally {
      const finish = this.#monotonic();
      this.#end = windowEnd(finish, MINUTE_MS);
      // The query is synchronous. If it crossed a boundary, only the work
      // since the start of the new minute counts toward its remaining budget.
      this.#spent = this.#end === end ? this.#spent + (finish - start) : finish - (this.#end - MINUTE_MS);
    }
  }
}

export class ReviewsCache<T> {
  readonly #ttl: number;
  readonly #capacity: number;
  readonly #entries = new Map<string, { until: number; value: T }>();

  constructor(ttlMs: number, capacity: number) {
    this.#ttl = ttlMs;
    this.#capacity = capacity;
  }

  get(key: string, ms: number): T | undefined {
    const entry = this.#entries.get(key);
    if (!entry) return undefined;
    this.#entries.delete(key);
    if (ms >= entry.until) return undefined;
    this.#entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ms: number): void {
    if (this.#ttl === 0) return;
    if (this.#entries.size >= this.#capacity) {
      const oldest = this.#entries.keys().next();
      if (!oldest.done) this.#entries.delete(oldest.value);
    }
    this.#entries.set(key, { until: ms + this.#ttl, value });
  }
}

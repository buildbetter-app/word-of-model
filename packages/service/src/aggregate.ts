import {
  CHECKS, EVIDENCE_HIGH_GROUPS, EVIDENCE_MEDIUM_GROUPS, FAILURE_MODES, MODE_MIN_GROUPS,
} from '@wom/contract';
import type { CatalogVersion, Cell, GroupsBucket, ReviewsBucket, ReviewsInput, ReviewsOutput, Scope, Stats } from '@wom/contract';
import type { ReviewFilter, ReviewTotals } from './store/review-queries.ts';

type Fraction = [numerator: bigint, denominator: bigint];
type Metric = { sum: Fraction; defined: number; reported: boolean };
export type GroupTotals = { reviews: number; outcome: boolean; newest: string | null; metrics: Metric[] };

const ZERO: Fraction = [0n, 1n];
const BASE_METRICS = 9;
const newMetric = (): Metric => ({ sum: ZERO, defined: 0, reported: false });

export function newGroup(): GroupTotals {
  return {
    reviews: 0, outcome: false, newest: null,
    metrics: Array.from({ length: BASE_METRICS + CHECKS.length + FAILURE_MODES.length }, newMetric),
  };
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

function plus(a: Fraction, b: Fraction): Fraction {
  if (b[0] === 0n) return a;
  const common = gcd(a[1], b[1]);
  const n = a[0] * (b[1] / common) + b[0] * (a[1] / common);
  const d = (a[1] / common) * b[1];
  const divisor = gcd(n, d);
  return [n / divisor, d / divisor];
}

/** One SQLite row of exact per-reporter totals, in the SELECT order. */
export function addReporter(group: GroupTotals, row: readonly (number | string | null)[]): void {
  const [reviews, infra, full, none, checked, firstPass, decided, merged, redone, rounds, retries, newest, ...modes] =
    row as [number, number, number, number, number, number, number, number, number, number, number, string | null, ...number[]];
  const outcomes = reviews - infra;
  group.reviews += reviews;
  group.outcome ||= outcomes > 0;
  if (newest !== null && (group.newest === null || newest > group.newest)) group.newest = newest;
  const terms: [number, number][] = [
    [full, outcomes], [none, outcomes], [checked, outcomes], [firstPass, checked], [merged, decided],
    [redone, outcomes], [rounds, outcomes], [retries, outcomes], [infra, reviews],
    ...modes.map((n): [number, number] => [n, outcomes]),
  ];
  for (const [i, [n, d]] of terms.entries()) {
    if (d === 0) continue;
    const metric = group.metrics[i]!;
    metric.defined++;
    metric.reported ||= n > 0;
    if (n > 0) metric.sum = plus(metric.sum, [BigInt(n), BigInt(d)]);
  }
}

function reviewsBucket(n: number): ReviewsBucket {
  return n === 0 ? '0' : n < 10 ? '1_9' : n < 100 ? '10_99' : n < 1000 ? '100_999' : '1000_plus';
}

function groupsBucket(n: number): GroupsBucket {
  return n === 0 ? '0' : n < 5 ? '1_4' : n < 10 ? '5_9' : n < 25 ? '10_24' : '25_plus';
}

function stats(groups: readonly GroupTotals[], newest: string, mine: boolean, threshold: number): Stats {
  const modeThreshold = mine ? 1 : Math.min(MODE_MIN_GROUPS, threshold);
  function weighted(index: number, scale: number) {
    let sum = ZERO;
    let defined = 0;
    let reported = 0;
    for (const group of groups) {
      const metric = group.metrics[index]!;
      if (metric.defined === 0) continue;
      defined++;
      if (metric.reported) reported++;
      sum = plus(sum, [metric.sum[0], metric.sum[1] * BigInt(metric.defined)]);
    }
    const divisor = sum[1] * BigInt(defined || 1);
    // Round a nonnegative exact fraction once, ties toward positive infinity.
    const rounded = (2n * BigInt(scale) * sum[0] + divisor) / (2n * divisor);
    return { value: Number(rounded) / scale, defined, reported };
  }
  const rate = (index: number) => weighted(index, 100).value;
  const nullableRate = (index: number) => {
    const { value, defined } = weighted(index, 100);
    return defined < (mine ? 1 : threshold) ? null : value;
  };
  function modes<K extends string>(keys: readonly K[], first: number): Partial<Record<K, number>> {
    const result: Partial<Record<K, number>> = {};
    keys.forEach((key, i) => {
      const { value, reported } = weighted(first + i, 100);
      if (reported >= modeThreshold && (mine || value > 0)) result[key] = value;
    });
    return result;
  }
  return {
    finished_full_rate: rate(0), finished_none_rate: rate(1), checked_rate: rate(2),
    first_pass_rate: nullableRate(3), merged_rate: nullableRate(4), redone_rate: rate(5),
    mean_review_rounds: weighted(6, 10).value, mean_retries: weighted(7, 10).value,
    check_rates: modes(CHECKS, BASE_METRICS), failure_mode_rates: modes(FAILURE_MODES, BASE_METRICS + CHECKS.length),
    harness_failure_rate: rate(8), newest_review_month: newest.slice(0, 7),
  };
}

type Dimensions = Pick<Cell, 'model' | 'harness' | 'effort' | 'task_type'>;

function cell(dimensions: Dimensions, groups: readonly GroupTotals[], mine: boolean, threshold: number): Cell {
  let outcomeGroups = 0;
  let reviews = 0;
  let newest = '';
  for (const group of groups) {
    if (group.outcome) outcomeGroups++;
    reviews += group.reviews;
    if (group.newest !== null && group.newest > newest) newest = group.newest;
  }
  const evidence = outcomeGroups === 0 ? 'none' : mine ? 'own' : outcomeGroups < threshold ? 'insufficient' :
    outcomeGroups >= EVIDENCE_HIGH_GROUPS ? 'high' : outcomeGroups >= EVIDENCE_MEDIUM_GROUPS ? 'medium' : 'low';
  return {
    ...dimensions, evidence, groups: mine ? '0' : groupsBucket(outcomeGroups), reviews: reviewsBucket(reviews),
    own_reviews: mine ? reviews : null,
    stats: evidence === 'none' || evidence === 'insufficient' ? null : stats(groups, newest, mine, threshold),
  };
}

export function aggregateReviews(o: {
  filter: ReviewFilter; totals: ReviewTotals; scope: Scope; minGroups: number;
  windowDays: ReviewsInput['window_days']; catalogVersion: CatalogVersion;
}): ReviewsOutput {
  const { filter: {model, harness, effort, task_type}, totals, scope, minGroups, windowDays, catalogVersion } = o;
  const mine = scope === 'mine';
  return {
    contract: 1, catalog_version: catalogVersion, client_catalog_version: null, scope, window_days: windowDays,
    min_groups: minGroups, summary: cell({ model, harness, effort, task_type }, totals.summary, mine, minGroups),
    breakdown: totals.breakdown.map(({ key, groups }) => cell({ ...key, task_type }, groups, mine, minGroups)),
    truncated: totals.truncated,
  };
}

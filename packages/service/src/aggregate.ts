import {
  BREAKDOWN_MAX, CHECKS, EVIDENCE_HIGH_GROUPS, EVIDENCE_MEDIUM_GROUPS, FAILURE_MODES,
  MODE_MIN_GROUPS, REVIEWS_BUCKETS, WomError,
} from '@wom/contract';
import type { CatalogVersion, Cell, GroupsBucket, ReviewsBucket, ReviewsInput, ReviewsOutput, Scope, Stats } from '@wom/contract';
import { sameCell } from './store/review-queries.ts';
import type { CellKey, ReporterTotals, ReviewFilter, ReviewTotals } from './store/review-queries.ts';

type Counts = (row: ReporterTotals) => [numerator: number, denominator: number];
type Groups = Map<string, ReporterTotals[]>;

function reviewsBucket(n: number): ReviewsBucket {
  return n === 0 ? '0' : n < 10 ? '1_9' : n < 100 ? '10_99' : n < 1000 ? '100_999' : '1000_plus';
}

function groupsBucket(n: number): GroupsBucket {
  return n === 0 ? '0' : n < 5 ? '1_4' : n < 10 ? '5_9' : n < 25 ? '10_24' : '25_plus';
}

function byGroup(rows: readonly ReporterTotals[]): Groups {
  const groups: Groups = new Map();
  for (const row of rows) {
    const key = row.group_slug ?? row.reporter;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [row]);
    else group.push(row);
  }
  return groups;
}

const outcomes = (row: ReporterTotals): number => row.reviews - row.infra;

function weighted(groups: Groups, counts: Counts) {
  let sum = 0;
  let definedGroups = 0;
  let reportingGroups = 0;
  for (const reporters of groups.values()) {
    let reporterMeanSum = 0;
    let definedReporters = 0;
    let reported = false;
    for (const row of reporters) {
      const [numerator, denominator] = counts(row);
      if (denominator === 0) continue;
      definedReporters++;
      reporterMeanSum += numerator / denominator;
      if (numerator > 0) reported = true;
    }
    if (definedReporters !== 0) {
      definedGroups++;
      sum += reporterMeanSum / definedReporters;
      if (reported) reportingGroups++;
    }
  }
  return { value: definedGroups === 0 ? 0 : sum / definedGroups, definedGroups, reportingGroups };
}

function round(value: number, scale: number): number {
  return Math.round((value + Number.EPSILON) * scale) / scale;
}

function stats(groups: Groups, newest: string, mine: boolean, threshold: number): Stats {
  // A mine query supplies exactly one reporter, so this reduces to its plain means.
  const metricThreshold = mine ? 1 : threshold;
  const modeThreshold = mine ? 1 : Math.min(MODE_MIN_GROUPS, threshold);
  const rate = (counts: Counts) => round(weighted(groups, counts).value, 100);
  const mean = (counts: Counts) => round(weighted(groups, counts).value, 10);
  const nullableRate = (counts: Counts) => {
    const { value, definedGroups } = weighted(groups, counts);
    return definedGroups < metricThreshold ? null : round(value, 100);
  };
  function modes<K extends string>(keys: readonly K[], field: 'checks' | 'failure_modes'): Partial<Record<K, number>> {
    const result: Partial<Record<K, number>> = {};
    keys.forEach((key, i) => {
      const { value, reportingGroups } = weighted(groups, (row) => [Number(row[field][i]), outcomes(row)]);
      const rounded = round(value, 100);
      if (reportingGroups >= modeThreshold && (mine || rounded > 0)) result[key] = rounded;
    });
    return result;
  }
  return {
    finished_full_rate: rate((r) => [r.full, outcomes(r)]),
    finished_none_rate: rate((r) => [r.none, outcomes(r)]),
    checked_rate: rate((r) => [r.checked, outcomes(r)]),
    first_pass_rate: nullableRate((r) => [r.first_pass, r.checked]),
    merged_rate: nullableRate((r) => [r.merged, r.decided]),
    redone_rate: rate((r) => [r.redone, outcomes(r)]),
    mean_review_rounds: mean((r) => [r.rounds, outcomes(r)]),
    mean_retries: mean((r) => [r.retries, outcomes(r)]),
    check_rates: modes(CHECKS, 'checks'),
    failure_mode_rates: modes(FAILURE_MODES, 'failure_modes'),
    harness_failure_rate: rate((r) => [r.infra, r.reviews]),
    newest_review_month: newest.slice(0, 7),
  };
}

type FilterDimensions = Pick<Cell, 'model' | 'harness' | 'effort' | 'task_type'>;

function cell(dimensions: FilterDimensions, rows: readonly ReporterTotals[], unverified: number, mine: boolean, threshold: number): Cell {
  const groups = byGroup(rows);
  let outcomeGroups = 0;
  let reviews = 0;
  let newest = '';
  for (const reporters of groups.values()) {
    if (reporters.some((row) => outcomes(row) > 0)) outcomeGroups++;
    for (const row of reporters) {
      reviews += row.reviews;
      if (row.newest !== null && row.newest > newest) newest = row.newest;
    }
  }
  const evidence = outcomeGroups === 0 ? 'none' : mine ? 'own' : outcomeGroups < threshold ? 'insufficient' :
    outcomeGroups >= EVIDENCE_HIGH_GROUPS ? 'high' : outcomeGroups >= EVIDENCE_MEDIUM_GROUPS ? 'medium' : 'low';
  return {
    ...dimensions,
    evidence,
    groups: mine ? '0' : groupsBucket(outcomeGroups),
    reviews: reviewsBucket(reviews),
    unverified_reviews: mine ? '0' : reviewsBucket(unverified),
    own_reviews: mine ? reviews : null,
    stats: evidence === 'none' || evidence === 'insufficient' ? null : stats(groups, newest, mine, threshold),
  };
}

const evidenceOrder: readonly Cell['evidence'][] = ['high', 'medium', 'low', 'own', 'insufficient', 'none'];
function compareText(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }

export function aggregateReviews(o: {
  filter: ReviewFilter;
  totals: ReviewTotals;
  scope: Scope;
  minGroups: number;
  windowDays: ReviewsInput['window_days'];
  catalogVersion: CatalogVersion;
}): ReviewsOutput {
  const { filter, totals, scope, minGroups, windowDays, catalogVersion } = o;
  const mine = scope === 'mine';
  const { model, harness, effort, task_type } = filter;
  const breakdown: (Cell & CellKey)[] = [];
  // SQL already orders all the reporter totals for an individual cell together.
  for (let offset = 0; offset < totals.breakdown.length;) {
    const key = totals.breakdown[offset];
    if (key === undefined) throw new WomError('internal');
    let end = offset + 1;
    while (end < totals.breakdown.length && sameCell(key, totals.breakdown[end]!)) end++;
    const dimensions = { model: key.model, harness: key.harness, effort: key.effort, task_type };
    const value = cell(dimensions, totals.breakdown.slice(offset, end), 0, mine, minGroups);
    if (value.evidence !== 'none') breakdown.push({ ...value, ...dimensions });
    offset = end;
  }
  breakdown.sort((a, b) => evidenceOrder.indexOf(a.evidence) - evidenceOrder.indexOf(b.evidence)
    || REVIEWS_BUCKETS.indexOf(b.reviews) - REVIEWS_BUCKETS.indexOf(a.reviews)
    || compareText(a.model, b.model) || compareText(a.harness, b.harness) || compareText(a.effort, b.effort));
  return {
    contract: 1,
    catalog_version: catalogVersion,
    client_catalog_version: null,
    scope,
    window_days: windowDays,
    min_groups: minGroups,
    summary: cell({ model, harness, effort, task_type }, totals.summary, totals.unverified, mine, minGroups),
    breakdown: breakdown.slice(0, BREAKDOWN_MAX),
    truncated: totals.truncated || breakdown.length > BREAKDOWN_MAX,
  };
}

export function addUnverifiedBreakdown(output: ReviewsOutput, counts: (CellKey & { count: number })[]): ReviewsOutput {
  return {
    ...output,
    breakdown: output.breakdown.map((cell) => ({
      ...cell,
      unverified_reviews: reviewsBucket(counts.find((row) =>
        row.model === cell.model && row.harness === cell.harness && row.effort === cell.effort)?.count ?? 0),
    })),
  };
}

export function breakdownKeys(output: ReviewsOutput): CellKey[] {
  return output.breakdown.map(({ model, harness, effort }) => {
    if (model === null || harness === null || effort === null) throw new WomError('internal');
    return { model, harness, effort };
  });
}

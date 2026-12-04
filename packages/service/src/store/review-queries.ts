import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { BREAKDOWN_MAX, CHECKS, EVIDENCE_HIGH_GROUPS, EVIDENCE_MEDIUM_GROUPS, FAILURE_MODES } from '@wom/contract';
import type { Effort, HarnessId, IsoDate, ModelId, ReporterId, TaskType } from '@wom/contract';
import { addReporter, newGroup } from '../aggregate.ts';
import type { GroupTotals } from '../aggregate.ts';

export type ReviewFilter = {
  model: ModelId | null;
  harness: HarnessId | null;
  effort: Effort | null;
  task_type: TaskType | null;
  from: IsoDate;
  through: IsoDate;
};

// JSON arrays of canonical snapshot ids, built once per service. They are bind
// parameters, not persisted tables, and stay below SQLite's parameter-count limit.
export type CatalogIds = { models: string; harnesses: string };

export type CellKey = { model: ModelId; harness: HarnessId; effort: Effort };

export type ReviewTotals = {
  summary: GroupTotals[];
  breakdown: { key: CellKey; groups: GroupTotals[] }[];
  truncated: boolean;
};

const outcome = 'r.infra_only = 0';
const checkColumns = CHECKS.map((_, i) => `check_${i}` as const);
const failureColumns = FAILURE_MODES.map((_, i) => `failure_${i}` as const);
const modeSums = (field: 'checks' | 'failure_modes', columns: readonly string[]) => columns.map(
  (column, i) => `SUM(${outcome} AND (r.${field} & ${1 << i}) <> 0) AS ${column}`,
).join(', ');
const sums = `
  r.reporter_id AS reporter, COALESCE(p.group_slug, p.id) AS group_key,
  COUNT(*) AS reviews,
  SUM(r.infra_only) AS infra,
  SUM(${outcome} AND r.finished = 'full') AS full,
  SUM(${outcome} AND r.finished = 'none') AS none,
  SUM(${outcome} AND r.checks <> 0) AS checked,
  SUM(${outcome} AND r.first_pass IS 1) AS first_pass,
  SUM(${outcome} AND r.merge_state IN ('merged', 'rejected')) AS decided,
  SUM(${outcome} AND r.merge_state = 'merged') AS merged,
  SUM(${outcome} AND r.redone_by_other = 1) AS redone,
  SUM(CASE WHEN ${outcome} THEN r.review_rounds ELSE 0 END) AS rounds,
  SUM(CASE WHEN ${outcome} THEN r.retries ELSE 0 END) AS retries,
  MAX(CASE WHEN ${outcome} THEN r.created_on END) AS newest,
  ${modeSums('checks', checkColumns)},
  ${modeSums('failure_modes', failureColumns)}`;
const cellColumns = 'r.model_id, r.harness_id, r.effort';
const cellSelect = 'r.model_id AS model, r.harness_id AS harness, r.effort';

const countFields = [
  'reviews', 'infra', 'full', 'none', 'checked', 'first_pass', 'decided', 'merged',
  'redone', 'rounds', 'retries', 'newest', ...checkColumns, ...failureColumns,
].join(', ');
const dimensions = 'model, harness, effort';
const grouped = `wom_group(${countFields})`;

function match(filter: ReviewFilter, ids: CatalogIds, mine: ReporterId | null): { from: string; bind: SQLInputValue[] } {
  const where = ['p.revoked = 0', 'r.created_on BETWEEN ? AND ?'];
  const bind: SQLInputValue[] = [filter.from, filter.through];
  for (const [column, filterValue, canonical] of [
    ['model_id', filter.model, ids.models], ['harness_id', filter.harness, ids.harnesses],
  ] as const) {
    where.push(filterValue === null ? `r.${column} IN (SELECT value FROM json_each(?))` : `r.${column} = ?`);
    bind.push(filterValue ?? canonical);
  }
  if (filter.effort !== null) {
    where.push('r.effort = ?');
    bind.push(filter.effort);
  }
  if (filter.task_type !== null) {
    where.push('r.task_type = ?');
    bind.push(filter.task_type);
  }
  const index = mine !== null ? 'reviews_by_reporter' : filter.model !== null ? 'reviews_by_model' : 'reviews_by_harness';
  if (mine === null) where.push("p.identity = 'invite'");
  else {
    where.push('r.reporter_id = ?');
    bind.push(mine);
  }
  return { from: `FROM reviews r INDEXED BY ${index} CROSS JOIN reporters p ON p.id = r.reporter_id WHERE ${where.join(' AND ')}`, bind };
}


// SQLite owns grouping and invokes one exact vector reduction per reporter.
// The state IDs are scoped to a single query and cleared on exceptional exits.
export function createReviewQueries(db: DatabaseSync) {
  const states = new Map<number, GroupTotals>();
  let next = 0;
  db.aggregate<number>('wom_group', {
    varargs: true,
    start() {
      states.set(++next, newGroup());
      return next;
    },
    step(state, ...values) {
      addReporter(states.get(state)!, values as (number | string | null)[]);
      return state;
    },
    result(state) {
      const totals = states.get(state)!;
      states.delete(state);
      return JSON.stringify(totals, (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value);
    },
  });

  function group(row: { totals: unknown }): GroupTotals {
    const totals = JSON.parse(String(row.totals)) as GroupTotals;
    for (const metric of totals.metrics) {
      metric.sum = [BigInt(metric.sum[0]), BigInt(metric.sum[1])];
    }
    return totals;
  }

  return (filter: ReviewFilter, ids: CatalogIds, mine: ReporterId | null, minGroups: number): ReviewTotals => {
    const { from, bind } = match(filter, ids, mine);
    const select = `SELECT ${sums} ${from} GROUP BY r.reporter_id`;
    try {
      const summary = db.prepare(`SELECT ${grouped} AS totals FROM (${select}) GROUP BY group_key`).all(...bind)
        .map(row => group({ totals: row.totals }));
      if (filter.model !== null && filter.harness !== null && filter.effort !== null) {
        return { summary, breakdown: [], truncated: false };
      }
      // Rank complete cells from group-level evidence and review totals before
      // materializing exact group vectors for the selected cells.
      const evidence = mine !== null ? '3' : `CASE WHEN outcomes < ? THEN 4
        WHEN outcomes >= ${EVIDENCE_HIGH_GROUPS} THEN 0
        WHEN outcomes >= ${EVIDENCE_MEDIUM_GROUPS} THEN 1 ELSE 2 END`;
      const cells = db.prepare(`WITH reporter_cells AS MATERIALIZED (
          SELECT ${cellSelect}, ${sums} ${from} GROUP BY ${cellColumns}, r.reporter_id
        ), cell_groups AS (
          SELECT ${dimensions}, group_key, SUM(reviews) AS reviews, MAX(reviews > infra) AS has_outcome
          FROM reporter_cells GROUP BY ${dimensions}, group_key
        ), eligible AS (
          SELECT ${dimensions}, SUM(reviews) AS size, SUM(has_outcome) AS outcomes
          FROM cell_groups GROUP BY ${dimensions} HAVING outcomes > 0
        ), ranked AS (
          SELECT ${dimensions}, ROW_NUMBER() OVER (ORDER BY ${evidence},
            CASE WHEN size >= 1000 THEN 4 WHEN size >= 100 THEN 3 WHEN size >= 10 THEN 2 ELSE 1 END DESC,
            ${dimensions}) AS rank FROM eligible
        ), chosen AS MATERIALIZED (SELECT * FROM ranked WHERE rank <= ?)
        SELECT chosen.rank, chosen.model, chosen.harness, chosen.effort,
          CASE WHEN chosen.rank <= ${BREAKDOWN_MAX} THEN ${grouped} END AS totals
        FROM chosen JOIN reporter_cells USING (model, harness, effort)
        GROUP BY chosen.rank, reporter_cells.group_key ORDER BY chosen.rank`);
      const breakdown: ReviewTotals['breakdown'] = [];
      let truncated = false;
      for (const row of cells.iterate(...bind, ...(mine === null ? [minGroups] : []), BREAKDOWN_MAX + 1)) {
        const rank = Number(row.rank);
        if (rank > BREAKDOWN_MAX) { truncated = true; break; }
        if (breakdown.length < rank) {
          breakdown.push({ key: { model: row.model, harness: row.harness, effort: row.effort } as CellKey, groups: [] });
        }
        breakdown[rank - 1]!.groups.push(group({ totals: row.totals }));
      }
      return { summary, breakdown, truncated };
    } finally {
      states.clear();
      next = 0;
    }
  };
}

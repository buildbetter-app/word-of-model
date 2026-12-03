import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { CHECKS, FAILURE_MODES } from '@wom/contract';
import type { Effort, GroupSlug, HarnessId, IsoDate, ModelId, ReporterId, TaskType } from '@wom/contract';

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

export type ReporterTotals = {
  reporter: ReporterId;
  group_slug: GroupSlug | null;
  reviews: number;
  infra: number;
  full: number;
  none: number;
  checked: number;
  first_pass: number;
  decided: number;
  merged: number;
  redone: number;
  rounds: number;
  retries: number;
  newest: IsoDate | null;
  checks: number[];
  failure_modes: number[];
};

type CellTotals = ReporterTotals & CellKey;
export type ReviewTotals = {
  summary: ReporterTotals[];
  unverified: number;
  breakdown: CellTotals[];
  truncated: boolean;
};

const MAX_BREAKDOWN_ROWS = 50_000;
const outcome = 'r.infra_only = 0';
const checkColumns = CHECKS.map((_, i) => `check_${i}` as const);
const failureColumns = FAILURE_MODES.map((_, i) => `failure_${i}` as const);
const modeSums = (field: 'checks' | 'failure_modes', columns: readonly string[]) => columns.map(
  (column, i) => `SUM(${outcome} AND (r.${field} & ${1 << i}) <> 0) AS ${column}`,
).join(', ');
const sums = `
  r.reporter_id AS reporter, p.group_slug,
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

function match(filter: ReviewFilter, ids: CatalogIds): { from: string; bind: SQLInputValue[] } {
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
  return { from: `FROM reviews r JOIN reporters p ON p.id = r.reporter_id WHERE ${where.join(' AND ')}`, bind };
}

type SqlTotals = Omit<ReporterTotals, 'checks' | 'failure_modes'> & Record<`check_${number}` | `failure_${number}`, number>;

// The SELECT list and STRICT table constraints fix every value's type.
function readTotals(row: SqlTotals): ReporterTotals {
  return {
    reporter: row.reporter, group_slug: row.group_slug, reviews: row.reviews,
    infra: row.infra, full: row.full, none: row.none, checked: row.checked, first_pass: row.first_pass,
    decided: row.decided, merged: row.merged, redone: row.redone, rounds: row.rounds, retries: row.retries,
    newest: row.newest, checks: checkColumns.map((column) => Number(row[column])),
    failure_modes: failureColumns.map((column) => Number(row[column])),
  };
}

export function sameCell(a: CellKey, b: CellKey): boolean {
  return a.model === b.model && a.harness === b.harness && a.effort === b.effort;
}

export function queryReviewTotals(db: DatabaseSync, filter: ReviewFilter, ids: CatalogIds, mine: ReporterId | null): ReviewTotals {
  const { from, bind } = match(filter, ids);
  // Invite is the only trusted identity in v0; no reserved GitHub row is promoted.
  const trusted = mine === null ? " AND p.identity = 'invite'" : ' AND r.reporter_id = ?';
  const args = mine === null ? bind : [...bind, mine];
  const summary = db.prepare(`SELECT ${sums} ${from}${trusted} GROUP BY r.reporter_id ORDER BY r.reporter_id`)
    .all(...args).map((row) => readTotals(row as unknown as SqlTotals));
  const unverified = mine === null
    ? Number(db.prepare(`SELECT COUNT(*) AS n ${from} AND p.identity <> 'invite'`).get(...bind)?.n)
    : 0;
  const breakdown: CellTotals[] = [];
  let truncated = false;
  if (filter.model === null || filter.harness === null || filter.effort === null) {
    const query = db.prepare(`SELECT ${cellSelect}, ${sums} ${from}${trusted}
      GROUP BY ${cellColumns}, r.reporter_id ORDER BY ${cellColumns}, r.reporter_id LIMIT ?`);
    for (const row of query.iterate(...args, MAX_BREAKDOWN_ROWS + 1)) {
      const { model, harness, effort } = row as unknown as CellKey;
      const key = { model, harness, effort };
      if (breakdown.length === MAX_BREAKDOWN_ROWS) {
        // The one lookahead row distinguishes a full final cell from a partial one.
        truncated = true;
        for (let last = breakdown.at(-1); last !== undefined && sameCell(last, key); last = breakdown.at(-1)) breakdown.pop();
        break;
      }
      breakdown.push({ ...key, ...readTotals(row as unknown as SqlTotals) });
    }
  }
  return { summary, unverified, breakdown, truncated };
}

/** Anonymous counts cannot compete with trusted rows for breakdown slots or the row budget. */
export function queryUnverifiedCells(db: DatabaseSync, filter: ReviewFilter, ids: CatalogIds, cells: readonly CellKey[]): (CellKey & { count: number })[] {
  if (cells.length === 0) return [];
  const { from, bind } = match(filter, ids);
  const values = cells.map(() => '(?, ?, ?)').join(', ');
  return db.prepare(`SELECT ${cellSelect}, COUNT(*) AS count ${from} AND p.identity <> 'invite'
    AND (${cellColumns}) IN (VALUES ${values}) GROUP BY ${cellColumns}`)
    .all(...bind, ...cells.flatMap(({ model, harness, effort }) => [model, harness, effort])) as unknown as (CellKey & { count: number })[];
}

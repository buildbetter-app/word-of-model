import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { BEHAVIORS, REVIEWER_MODELS_MAX, REVIEWS_SCAN_MAX, TRAITS, WomError, reporterKind } from '@wom/contract';
import type { Identity, IsoDate, ModelReview, ReporterId, ReviewsInput, ReviewsOutput } from '@wom/contract';
import { WeightedMean } from '../aggregate.ts';

export type ReviewFilter = Pick<ReviewsInput,
  'model' | 'harness' | 'reviewer_model' | 'reviewer_harness' |
  'relationship' | 'task_type' | 'reporters' | 'limit' | 'offset'
> & { from: IsoDate; through: IsoDate };

export type CatalogIds = { models: string; harnesses: string };
export type ReviewResults = Pick<ReviewsOutput, 'summary' | 'by_reviewer_model' | 'reviews' | 'next_offset'>;

const dimensions = [
  ['subject_model', 'model'], ['subject_harness', 'harness'],
  ['reviewer_model', 'reviewer_model'], ['reviewer_harness', 'reviewer_harness'],
] as const;

function boundedRange(db: DatabaseSync, filter: ReviewFilter, mine: ReporterId | null) {
  const columns = mine === null
    ? dimensions.flatMap(([column, key]) => filter[key] === undefined ? [] : [[column, filter[key]] as const])
    : [['reporter_id', mine] as const];
  const visible = mine === null ? 'r.hidden = 0 AND ' : '';
  const dateBind = [filter.from, filter.through];
  for (const [column, value] of columns) {
    const index = column === 'reporter_id' ? 'reviews_by_reporter' : `reviews_by_${column}`;
    const from = `FROM reviews r INDEXED BY ${index}`;
    const range = `${visible}r.${column} = ? AND r.created_on BETWEEN ? AND ?`;
    const bind = [value, ...dateBind];
    const probe = db.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 ${from} WHERE ${range} LIMIT ?)`)
      .get(...bind, REVIEWS_SCAN_MAX + 1);
    if (Number(probe?.n) <= REVIEWS_SCAN_MAX) return { from, range, bind };
  }
  throw new WomError('review_query_too_broad');
}

function match(db: DatabaseSync, filter: ReviewFilter, ids: CatalogIds, mine: ReporterId | null) {
  const { from, range, bind: rangeBind } = boundedRange(db, filter, mine);
  const where = [range, 'p.revoked = 0'];
  const bind: SQLInputValue[] = [...rangeBind];
  for (const [column, key] of dimensions) {
    const value = filter[key];
    if (value === undefined) {
      where.push(`r.${column} IN (SELECT value FROM json_each(?))`);
      bind.push(key.endsWith('model') ? ids.models : ids.harnesses);
    } else {
      where.push(`r.${column} = ?`);
      bind.push(value);
    }
  }
  for (const key of ['task_type', 'relationship'] as const) {
    const value = filter[key];
    if (value === undefined) continue;
    where.push(`r.${key} = ?`);
    bind.push(value);
  }
  if (filter.reporters === 'invited') where.push("p.identity = 'invite'");
  return {
    sql: `${from} CROSS JOIN reporters p ON p.id = r.reporter_id WHERE ${where.join(' AND ')}`,
    bind,
  };
}

const groupKey = "CASE WHEN p.identity = 'invite' THEN COALESCE(p.group_slug, p.id) ELSE p.id END";
const behaviorSums = BEHAVIORS.flatMap(key => [`SUM(r.${key}) AS ${key}`, `COUNT(r.${key}) AS n_${key}`]);
const traitSums = TRAITS.map((key, bit) => `SUM((r.traits >> ${bit}) & 1) AS ${key}`);
const counted = ' AND r.hidden = 0 AND r.subject_model <> r.reviewer_model';

type SqlRow = Record<string, SQLOutputValue>;

function summary(rows: Iterable<SqlRow>): ReviewResults['summary'] {
  const overall = new WeightedMean();
  const behaviors = BEHAVIORS.map(key => ({ key, mean: new WeightedMean() }));
  const traits = TRAITS.map(key => ({ key, mean: new WeightedMean() }));
  function closeGroup() {
    overall.closeGroup();
    for (const { mean } of behaviors) mean.closeGroup();
    for (const { mean } of traits) mean.closeGroup();
  }

  let group: SQLOutputValue | undefined;
  let reviews = 0;
  let reporters = 0;
  let invitedGroups = 0;
  let newest = '';
  for (const row of rows) {
    if (group !== row.group_key) {
      closeGroup();
      group = row.group_key;
      if (row.identity === 'invite') invitedGroups++;
    }
    const count = Number(row.reviews);
    reviews += count;
    reporters++;
    const day = String(row.newest);
    if (day > newest) newest = day;
    overall.addReporter(Number(row.overall_sum), count);
    for (const { key, mean } of behaviors) mean.addReporter(Number(row[key]), Number(row[`n_${key}`]));
    for (const { key, mean } of traits) mean.addReporter(Number(row[key]), count);
  }
  closeGroup();
  return {
    reviews, reporters, invited_groups: invitedGroups, overall: overall.mean(),
    behaviors: Object.fromEntries(behaviors.map(({ key, mean }) => [key, mean.mean()])) as ReviewResults['summary']['behaviors'],
    trait_rates: Object.fromEntries(traits.filter(({ mean }) => mean.reported).map(({ key, mean }) => [key, mean.mean()])),
    newest_review_month: newest === '' ? null : newest.slice(0, 7),
  };
}

function reviewerModels(rows: Iterable<SqlRow>): ReviewResults['by_reviewer_model'] {
  const result: ReviewResults['by_reviewer_model'] = [];
  let model: string | undefined;
  let group: SQLOutputValue | undefined;
  let mean = new WeightedMean();
  let reviews = 0;
  let reporters = 0;
  function closeModel() {
    if (model === undefined) return;
    mean.closeGroup();
    const overall = mean.mean();
    if (overall === null) throw new WomError('internal');
    result.push({ model_id: model, reviews, reporters, overall });
  }
  for (const row of rows) {
    if (model !== row.reviewer_model) {
      closeModel();
      model = String(row.reviewer_model);
      group = undefined;
      mean = new WeightedMean();
      reviews = 0;
      reporters = 0;
    }
    if (group !== row.group_key) {
      mean.closeGroup();
      group = row.group_key;
    }
    const count = Number(row.reviews);
    reviews += count;
    reporters++;
    mean.addReporter(Number(row.overall_sum), count);
  }
  closeModel();
  return result;
}

function review(row: SqlRow): ModelReview {
  return {
    review_id: row.id as ModelReview['review_id'], created_on: row.created_on as IsoDate,
    subject: { model_id: String(row.subject_model), harness_id: String(row.subject_harness), effort: row.subject_effort as ModelReview['subject']['effort'] },
    reviewer: { model_id: String(row.reviewer_model), harness_id: String(row.reviewer_harness), effort: row.reviewer_effort as ModelReview['reviewer']['effort'] },
    self_review: row.subject_model === row.reviewer_model,
    reporter_kind: reporterKind(row.identity as Identity),
    relationship: row.relationship as ModelReview['relationship'],
    task_type: row.task_type as ModelReview['task_type'],
    interactions: Number(row.interactions), overall: Number(row.overall),
    behaviors: Object.fromEntries(BEHAVIORS.flatMap(key => row[key] === null ? [] : [[key, row[key]]])),
    traits: TRAITS.filter((_, i) => (Number(row.traits) & 2 ** i) !== 0),
    reasoning: row.reasoning as string,
    ...(row.hidden === 1 ? { hidden: true } : {}),
  };
}

export function createReviewQueries(db: DatabaseSync) {
  return (filter: ReviewFilter, ids: CatalogIds, mine: ReporterId | null): ReviewResults => {
    const { sql, bind } = match(db, filter, ids, mine);
    const totals = summary(db.prepare(`SELECT ${groupKey} AS group_key, p.identity, COUNT(*) AS reviews,
      SUM(r.overall) AS overall_sum, MAX(r.created_on) AS newest,
      ${behaviorSums.join(', ')}, ${traitSums.join(', ')}
      ${sql}${counted} GROUP BY r.reporter_id ORDER BY group_key`).iterate(...bind));

    const models = reviewerModels(db.prepare(`WITH reporter_models AS MATERIALIZED (
        SELECT r.reviewer_model, r.reporter_id, ${groupKey} AS group_key, COUNT(*) AS reviews, SUM(r.overall) AS overall_sum
        ${sql}${counted} GROUP BY r.reviewer_model, r.reporter_id
      ), ranked AS (
        SELECT reviewer_model, SUM(reviews) AS size FROM reporter_models
        GROUP BY reviewer_model ORDER BY size DESC, reviewer_model LIMIT ${REVIEWER_MODELS_MAX}
      )
      SELECT reporter_models.* FROM ranked JOIN reporter_models USING (reviewer_model)
      ORDER BY ranked.size DESC, reviewer_model, group_key`).iterate(...bind));

    // Page before reading the reasoning column. The extra sequence supplies next_offset.
    const page = db.prepare(`WITH page AS MATERIALIZED (
        SELECT r.seq, p.identity ${sql} ORDER BY r.created_on DESC, r.seq DESC LIMIT ? OFFSET ?
      )
      SELECT r.id, r.created_on, r.subject_model, r.subject_harness, r.subject_effort,
        r.reviewer_model, r.reviewer_harness, r.reviewer_effort, r.relationship, r.task_type, r.interactions, r.overall,
        ${BEHAVIORS.map(key => `r.${key}`).join(', ')}, r.traits, r.reasoning, r.hidden, page.identity
      FROM page CROSS JOIN reviews r USING (seq) ORDER BY r.created_on DESC, r.seq DESC`)
      .all(...bind, filter.limit + 1, filter.offset);
    return {
      summary: totals, by_reviewer_model: models,
      reviews: page.slice(0, filter.limit).map(review),
      next_offset: page.length > filter.limit ? filter.offset + filter.limit : null,
    };
  };
}

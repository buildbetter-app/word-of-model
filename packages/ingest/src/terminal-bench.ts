import { IsoDate, SetEffort, Version } from '@wom/contract';
import type { BenchmarkResult, ModelId } from '@wom/contract';
import type { Archive } from './archive.ts';
import { publishedHarnesses, type Registry } from './registry.ts';
import { Audit, compare, decodeJson, fail, object, own } from './shared.ts';

export type Submission = { name: string; bytes: Uint8Array };
export type TerminalImport = { results: BenchmarkResult[]; audit: Audit };
const benchmarkId = 'terminal-bench';

export const benchmarkResultKey = (row: BenchmarkResult): string =>
  [row.benchmark, row.benchmark_version, row.model, row.harness, row.effort].join('\0');

function version(value: unknown): string | null {
  const parsed = Version.safeParse(value);
  return parsed.success ? parsed.data.split('.').map(part => String(Number(part)).padStart(part.length, '0')).join('.') : null;
}

function percent(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}

function round(value: number): number {
  // Shift the decimal exponent before rounding to avoid a binary product just below the half.
  const [mantissa, exponent = '0'] = String(value).split('e');
  return Math.round(Number(`${mantissa}e${Number(exponent) + 2}`)) / 100;
}

export function collectTerminalResults(files: Iterable<Submission>, registry: Registry, rejected?: Archive): TerminalImport {
  const benchmark = registry.benchmarks.find(row => row.id === benchmarkId);
  if (benchmark?.source !== 'terminal-bench' || benchmark.availability !== 'included') fail('terminal_benchmark');
  const modelNames = new Map<string, ModelId>();
  const harnessNames = new Map<string, string>();
  // Registry validation makes these namespaces disjoint within each entity kind.
  for (const { id, aliases } of registry.models) {
    for (const name of [id, ...aliases]) modelNames.set(name, id);
  }
  for (const { from, to } of registry.redirects) modelNames.set(from, to);
  for (const { id, aliases } of publishedHarnesses(registry)) {
    for (const name of [id, ...aliases]) harnessNames.set(name, id);
  }
  const audit = new Audit();
  if (rejected !== undefined) {
    for (const [reason, count] of rejected.rejected) {
      audit.skipped.set(reason, count);
      audit.recordsSkipped += count;
    }
    for (const { reason, raw } of rejected.rejectedPaths) audit.detail(reason, raw);
  }
  const unique = new Map<string, { name: string; row: BenchmarkResult }>();
  let count = 0;
  let malformed = 0;
  for (const { name, bytes } of files) {
    count++;
    let data: Record<string, unknown> | null = null;
    try { data = object(decodeJson(bytes)); } catch { /* counted below */ }
    if (data === null) {
      malformed++;
      audit.skip('malformed_json', name);
      continue;
    }
    const leaderboard = Object.hasOwn(data, 'leaderboard') ? data.leaderboard : '4-0-0';
    const benchmarkVersion = typeof leaderboard === 'string' && /^\d{1,5}-\d{1,5}-\d{1,5}$/.test(leaderboard)
      ? version(leaderboard.replaceAll('-', '.')) : null;
    if (benchmarkVersion === null) {
      audit.skip('leaderboard_version', leaderboard);
      continue;
    }
    const date = IsoDate.safeParse(name.slice(0, 10));
    if (!date.success) {
      audit.skip('result_date', name);
      continue;
    }
    const effort = own(object(own(data, 'metadata')), 'reasoning_effort');
    const parsedEffort = SetEffort.safeParse(effort);
    if (!parsedEffort.success) {
      audit.skip('reasoning_effort', effort);
      continue;
    }
    const sourceFilter = object(own(data, 'source_filter'));
    const rawHarness = own(sourceFilter, 'agent');
    const harness = typeof rawHarness === 'string' ? harnessNames.get(rawHarness) : undefined;
    if (harness === undefined) {
      audit.skip('unknown_harness', rawHarness);
      continue;
    }
    const rawModel = own(sourceFilter, 'model_name');
    const model = typeof rawModel === 'string' ? modelNames.get(rawModel) ?? registry.terminalAliases.get(rawModel) : undefined;
    if (model === undefined) {
      audit.skip('unknown_model', rawModel);
      continue;
    }
    const upstreamVersion = own(sourceFilter, 'agent_version');
    const harnessVersion = version(upstreamVersion);
    if (harnessVersion === null && upstreamVersion !== undefined && upstreamVersion !== null) {
      audit.warn('invalid_harness_version', upstreamVersion);
    }
    const metrics = object(own(data, 'metrics'));
    const trials = own(metrics, 'n_trials');
    if (typeof trials !== 'number' || !Number.isInteger(trials) || trials < 1) {
      audit.skip('trials', trials);
      continue;
    }
    const accuracy = own(metrics, 'accuracy');
    const successes = own(metrics, 'successes');
    if (!percent(accuracy) || typeof successes !== 'number' || !Number.isInteger(successes) || successes < 0 || successes > trials) {
      audit.skip('accuracy', accuracy);
      audit.detail('accuracy', successes);
      continue;
    }
    const expected = successes / trials * 100;
    if (accuracy < expected - 0.1 || accuracy > expected + 0.1) {
      audit.skip('accuracy');
      continue;
    }
    const ci = own(metrics, 'accuracy_ci95_half_width');
    if (ci !== null && ci !== undefined && !percent(ci)) {
      audit.skip('confidence_interval', ci);
      continue;
    }
    const row: BenchmarkResult = {
      benchmark: benchmark.id, benchmark_version: benchmarkVersion, model, harness, harness_version: harnessVersion,
      effort: parsedEffort.data, metric: benchmark.metric, score: round(accuracy),
      ci95_half_width: percent(ci) ? round(ci) : null, trials,
      result_date: date.data.split('-').map((part, i) => String(Number(part)).padStart(i === 0 ? 4 : 2, '0')).join('-'),
      source: 'terminal-bench',
    };
    const key = benchmarkResultKey(row);
    const previous = unique.get(key);
    if (previous !== undefined) {
      const newest = compare(row.result_date, previous.row.result_date) || compare(name, previous.name);
      audit.skip('duplicate_result', newest > 0 ? previous.name : name);
      if (newest <= 0) continue;
    }
    unique.set(key, { name, row });
  }
  if (malformed * 5 > count) fail('terminal_malformed_limit');
  audit.used = unique.size;
  return { audit, results: [...unique.values()].sort((a, b) => compare(benchmarkResultKey(a.row), benchmarkResultKey(b.row))).map(item => item.row) };
}

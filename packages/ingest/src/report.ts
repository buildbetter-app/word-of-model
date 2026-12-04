import { RefreshCandidateSummary, RefreshPublicReport, parseOutput } from '@wom/contract';
import type { Snapshot, SourceId } from '@wom/contract';
import type { Candidate, ModelImport } from './models-dev.ts';
import type { TerminalImport } from './terminal-bench.ts';
import { compare, jsonText, sha256, type Audit } from './shared.ts';

function reasonCounts(counts: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...counts].sort(([a], [b]) => compare(a, b)));
}

export function makeReport(o: {
  changed: boolean; previous: Snapshot; next: Snapshot; models: ModelImport;
  terminal: TerminalImport; proposals: { candidates: Candidate[]; audit: Audit };
}): { summary: string; report: string; publicReport: unknown; candidateSummary: unknown; newCandidates: number } {
  const { models, terminal, next, previous, proposals, changed } = o;
  const lastModels = new Map(previous.models.map(row => [row.id, jsonText(row)]));
  const changedModels = next.models.filter(row => lastModels.get(row.id) !== jsonText(row)).map(row => row.id);
  const bySource = new Map<SourceId, Audit>([['models-dev', models.audit], ['terminal-bench', terminal.audit]]);
  const sources = next.sources.map(({ id, revision, records_used, records_skipped }) => {
    const audit = bySource.get(id);
    return {
      id, revision, records_used, records_skipped,
      skipped_by_reason: audit === undefined ? (records_skipped === 0 ? {} : { unverified_harness: records_skipped }) : reasonCounts(audit.skipped),
      warnings_by_reason: audit === undefined ? {} : reasonCounts(audit.warnings),
    };
  });
  const rejected = new Map<string, { source: SourceId; reason: string; raw: string; length: number; sha256_prefix: string }>();
  for (const [source, audit] of [...bySource, ['models-dev', proposals.audit] as const]) {
    for (const [key, item] of audit.details) {
      rejected.set(`${source}\0${key}`, { source, ...item, length: item.raw.length, sha256_prefix: sha256(item.raw).slice(0, 12) });
    }
  }
  const details = [...rejected.values()].sort((a, b) => compare(a.source, b.source) || compare(a.reason, b.reason) || compare(a.raw, b.raw));
  const candidates = proposals.candidates.map(({ id, flags }) => ({
    length: id.length, sha256_prefix: sha256(id).slice(0, 12), flags,
  }));
  const candidateSummary = parseOutput(RefreshCandidateSummary, { new_candidates: candidates.length, candidates });
  const report = {
    changed, catalog_version: next.catalog_version, ...candidateSummary, sources,
    models_changed: changedModels, needs_acknowledgement: models.acknowledgements,
    models_with_unknown_status: models.unknownStatus, rejected: details,
  };
  const summary = ['# Catalog refresh', '', `Snapshot changed: ${changed ? 'yes' : 'no'}.`, '', '## Sources', ''];
  for (const source of sources) {
    summary.push(`- \`${source.id}\` at \`${source.revision}\`: ${source.records_used} used, ${source.records_skipped} skipped`);
    for (const [reason, count] of Object.entries(source.skipped_by_reason)) summary.push(`  - Skipped: \`${reason}\` ${count}`);
    for (const [reason, count] of Object.entries(source.warnings_by_reason)) summary.push(`  - Warning: \`${reason}\` ${count}`);
  }
  function section(title: string, lines: string[]): void {
    summary.push('', `## ${title}`, '', ...(lines.length === 0 ? ['None.'] : lines.map(line => `- ${line}`)));
  }
  section('Models changed', changedModels.map(id => `\`${id}\``));
  section('Needs acknowledgement', models.acknowledgements.map(({ id, fields }) => `\`${id}\`: ${fields.map(field => `\`${field}\``).join(', ')}`));
  section('Models with an unknown status', models.unknownStatus.map(id => `\`${id}\``));
  section(`New candidates (${candidates.length})`, candidates.map(({ length, sha256_prefix, flags }) =>
    [`length ${length}, SHA-256 prefix \`${sha256_prefix}\``, ...flags.map(flag => `\`${flag}\``)].join(' ')));
  summary.push('', 'Run `pnpm catalog:propose` locally to write the candidate identifiers to `.cache/wom/proposals.json`.');
  section('Unmapped or rejected upstream strings', details.map(({ source, reason, length, sha256_prefix }) =>
    `\`${source}\` / \`${reason}\`: length ${length}, SHA-256 prefix \`${sha256_prefix}\``));
  const publicReport = parseOutput(RefreshPublicReport, { ...report, rejected: details.map(({ source, reason, length, sha256_prefix }) => (
    { source, reason, length, sha256_prefix }
  )) });
  return { summary: `${summary.join('\n')}\n`, report: jsonText(report), publicReport,
    candidateSummary, newCandidates: candidates.length };
}

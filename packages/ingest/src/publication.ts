import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { OUTPUT_SCHEMAS, parseOutput } from '@wom/contract';
import { jsonText } from './shared.ts';

function writeAtomic(path: string, contents: string, mode: number): void {
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, '.staged-'));
  try {
    const temporary = join(directory, 'output');
    writeFileSync(temporary, contents, { mode, flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const publications = {
  snapshot: { path: 'catalog/snapshot.json', schema: OUTPUT_SCHEMAS.publication.Snapshot },
  report: { path: '.cache/wom/refresh-public-report.json', schema: OUTPUT_SCHEMAS.publication.RefreshPublicReport },
  candidates: { path: '.cache/wom/candidate-summary.json', schema: OUTPUT_SCHEMAS.publication.RefreshCandidateSummary },
} as const;

export function writePublication(root: string, name: keyof typeof publications, value: unknown): void {
  const { path, schema } = publications[name];
  writeAtomic(join(root, path), jsonText(parseOutput(schema, value)), 0o644);
}

const localReports = {
  proposals: 'proposals.json',
  summary: 'refresh-summary.md',
  diagnostics: 'refresh-report.json',
} as const;

export function writeLocalReport(cache: string, name: keyof typeof localReports, contents: string): void {
  writeAtomic(join(cache, localReports[name]), contents, name === 'summary' ? 0o644 : 0o600);
}

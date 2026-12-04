import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]$/, '');
export const REAL_BUNDLE = join(ROOT, 'dist', 'wom.mjs');
export const FIXTURE_BUNDLE = join(ROOT, 'dist', 'wom-fixture.mjs');

export type Scenario = `E${number}` | 'harness';
export type Headers = Record<string, string>;
export type Wire = { method: string; path: string; headers: Headers; body: string };
export type Reply = { status: number; headers: Headers; body: string };
export type CliReply = { stdout: string; stderr: string; exit_code: number | null; signal: string | null };

type OnSurface<S extends string, T> = { [Name in S]: { surface: Name } & T }[S];
type StepBody =
  | OnSurface<'cli' | 'admin', { request: { argv: readonly string[]; stdin?: string }; response: CliReply; exit_code: number | null }>
  | OnSurface<'http' | 'mcp_http', { request: Wire; response: Reply; status: number }>
  | { surface: 'mcp_stdio'; request: { argv: readonly string[]; message: unknown }; response: { message?: unknown; stdout?: string; stderr?: string } };
export type Step = StepBody & { scenario: Scenario; ms: number };
export type SavedStep = Step & { seq: number };
export type Trace = (step: Step) => void;
export type ScenarioResult = 'passed' | 'failed' | 'not_run';

function gitShortSha(): string {
  return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
}

function pnpmVersion(): string {
  const value = execFileSync('corepack', ['pnpm', '--version'], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' },
  }).trim();
  if (!/^\d+\.\d+\.\d+$/.test(value)) throw new Error('Unexpected pnpm version');
  return value;
}

const sha = (file: string) => existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : null;

export class Transcript {
  readonly dir: string;
  private seq = 0;
  private readonly redactions = new Map<string, string>();
  private readonly unmaskedSteps: SavedStep[] = [];
  private readonly unmaskedServiceLogs: string[] = [];

  constructor(directory?: string) {
    const time = new Date().toISOString().replace(/:/g, '');
    const dir = directory ?? join(ROOT, 'e2e', 'artifacts', `${time}-${gitShortSha()}`);
    if (directory === undefined) mkdirSync(join(ROOT, 'e2e', 'artifacts'), { recursive: true });
    mkdirSync(dir);
    mkdirSync(join(dir, 'db'));
    this.dir = dir;
    this.redactPath(ROOT, '<worktree>');
    this.redactPath(homedir(), '<home>');
    this.redactPath(process.execPath, '<node>');
    // Covers paths in runtime diagnostics even outside a registered sandbox.
    this.redactPath(tmpdir(), '<temp>');
    this.write('transcript.jsonl', '');
    this.write('transcript.md', '# End-to-end transcript\n');
    this.write('service.log', '');
  }

  redactPath(from: string, to: string): void {
    if (from.length > 1) this.redactions.set(from, to);
  }

  redactSecret(value: string): void {
    this.redactions.set(value, `${value.slice(0, 4)}***`);
  }

  rawCanarySteps(scenario: 'E10' | 'E11'): SavedStep[] {
    return this.unmaskedSteps.filter(step => step.scenario === scenario);
  }

  rawServiceLogs(): readonly string[] {
    return this.unmaskedServiceLogs;
  }

  private mask(text: string): string {
    for (const [path, replacement] of [...this.redactions].sort(([a], [b]) => b.length - a.length)) {
      text = text.replaceAll(path, replacement);
      // The same path may occur in a serialized request body or stack trace.
      text = text.replaceAll(JSON.stringify(path).slice(1, -1), replacement);
    }
    return text;
  }

  record: Trace = (step) => {
    const saved = { seq: ++this.seq, ...step };
    const raw = JSON.stringify(saved);
    if (step.scenario === 'E10' || step.scenario === 'E11') this.unmaskedSteps.push(JSON.parse(raw) as SavedStep);
    const jsonl = this.mask(raw);
    appendFileSync(join(this.dir, 'transcript.jsonl'), `${jsonl}\n`);
    const pretty = JSON.stringify(JSON.parse(jsonl), null, 2);
    // An indented code block cannot be closed by text in an observed response.
    const block = pretty.split('\n').map((line) => `    ${line}`).join('\n');
    appendFileSync(join(this.dir, 'transcript.md'), `\n## ${saved.seq} · ${step.scenario} · ${step.surface}\n\n${block}\n`);
  };

  serviceLog(stdout: string, stderr: string): void {
    for (const text of [stdout, stderr]) {
      if (!text) continue;
      this.unmaskedServiceLogs.push(text);
      appendFileSync(join(this.dir, 'service.log'), this.mask(text.endsWith('\n') ? text : `${text}\n`));
    }
  }

  readSteps(): SavedStep[] {
    const lines = readFileSync(join(this.dir, 'transcript.jsonl'), 'utf8').trimEnd();
    return lines === '' ? [] : lines.split('\n').map((line) => JSON.parse(line) as SavedStep);
  }

  private write(name: string, contents: string): void {
    writeFileSync(join(this.dir, name), contents);
  }

  finish(results: Partial<Record<Scenario, ScenarioResult>>, catalogVersion: string | null): void {
    this.write('summary.json', `${JSON.stringify({
      scenarios: results,
      bundle_sha256: sha(REAL_BUNDLE),
      fixture_bundle_sha256: sha(FIXTURE_BUNDLE),
      node: process.version,
      pnpm: pnpmVersion(),
      catalog_version: catalogVersion,
    }, null, 2)}\n`);
  }
}

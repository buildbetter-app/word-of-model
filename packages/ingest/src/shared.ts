import { createHash } from 'node:crypto';

export type IngestCode =
  | 'invalid_command' | 'internal' | 'download_failed' | 'download_limit'
  | 'models_json' | 'models_provider' | 'models_forbidden_key' | 'models_missing_facts'
  | 'models_mass_withdrawal' | 'models_missing_previous_status'
  | 'terminal_revision' | 'terminal_git' | 'terminal_archive' | 'terminal_file_limit' | 'terminal_malformed_limit' | 'terminal_benchmark'
  | 'registry_shape' | 'registry_identity' | 'registry_model_slug' | 'registry_redirect' | 'registry_append_only'
  | 'registry_harness' | 'registry_benchmark' | 'registry_source_alias' | 'registry_base' | 'registry_base_missing'
  | 'snapshot_schema' | 'snapshot_registry' | 'catalog_version_limit';

export class IngestError extends Error {
  readonly code: IngestCode;
  constructor(code: IngestCode) {
    super(code);
    this.code = code;
  }
}

export function fail(code: IngestCode): never {
  throw new IngestError(code);
}

export const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
export const sha256 = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
export const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
export const forbiddenKey = (key: string): boolean => key === '__proto__' || key === 'constructor' || key === 'prototype';

export function object(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null ? value as Record<string, unknown> : null;
}

export function own(row: Record<string, unknown> | null, key: string): unknown {
  return row !== null && Object.hasOwn(row, key) ? row[key] : undefined;
}

export function decodeJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
}

export class Audit {
  used = 0;
  recordsSkipped = 0;
  readonly skipped = new Map<string, number>();
  readonly warnings = new Map<string, number>();
  readonly details = new Map<string, { reason: string; raw: string }>();

  detail(reason: string, value: unknown): void {
    if (typeof value === 'string') this.details.set(JSON.stringify([reason, value]), { reason, raw: value });
  }

  skip(reason: string, raw?: unknown): void {
    this.recordsSkipped++;
    this.skipped.set(reason, (this.skipped.get(reason) ?? 0) + 1);
    this.detail(reason, raw);
  }

  warn(reason: string, raw?: unknown): void {
    this.warnings.set(reason, (this.warnings.get(reason) ?? 0) + 1);
    this.detail(reason, raw);
  }
}

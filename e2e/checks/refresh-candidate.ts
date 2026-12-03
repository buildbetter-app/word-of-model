import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ModelId, lintModelSlug } from '@wom/contract';

// Section 11.3 defines one array of proposal rows.
const raw: unknown = JSON.parse(readFileSync('.cache/wom/proposals.json', 'utf8'));
function validId(value: unknown): value is string {
  const result = ModelId.safeParse(value);
  return result.success && lintModelSlug(result.data.split('/')[1]!).ok;
}

const allowedFlags = new Set(['no_digit', 'deprecated', 'single_segment']);
assert(Array.isArray(raw), 'Unrecognized catalog proposal format');
for (const item of raw as unknown[]) {
  assert(item !== null && typeof item === 'object' && !Array.isArray(item), 'Invalid catalog proposal row');
  const row = item as Record<string, unknown>;
  assert(Object.keys(row).length === 3 && ['id', 'aliases', 'flags'].every(key => Object.hasOwn(row, key)), 'Invalid catalog proposal fields');
  const { id, aliases, flags } = row;
  assert(validId(id), 'Invalid proposed model id');
  const lab = id.split('/')[0];
  assert(Array.isArray(aliases) && (aliases as unknown[]).every(alias => validId(alias) && alias.split('/')[0] === lab), 'Invalid proposed aliases');
  assert(Array.isArray(flags) && (flags as unknown[]).every(flag => typeof flag === 'string' && allowedFlags.has(flag)), 'Invalid proposal flags');
}
process.stdout.write(`${raw.length}\n`);

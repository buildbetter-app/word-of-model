import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ModelId, lintModelSlug } from '@wom/contract';

// 11.3 defines the proposal rows, not a JSON envelope. Accept the row array or a
// named proposals/candidates array; fail closed rather than assuming zero on an unknown format.
const raw: unknown = JSON.parse(readFileSync('.cache/wom/proposals.json', 'utf8'));
const envelope = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {};
const rows: unknown = Array.isArray(raw) ? raw : envelope.proposals ?? envelope.candidates;
assert(Array.isArray(rows), 'Unrecognized catalog proposal format');
for (const row of rows) {
  const result = ModelId.safeParse(row?.id);
  assert(result.success && lintModelSlug(result.data.split('/')[1]!).ok, 'Invalid proposed model id');
}
process.stdout.write(`${rows.length}\n`);

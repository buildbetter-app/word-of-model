import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';

import { schemaViolations } from '../scripts/check-strings.ts';

test('S1: the schema walk rejects even an enum-keyed loose record', () => {
  const keys = z.enum(['known']);
  const value = z.boolean();
  assert.deepEqual(schemaViolations('Strict', z.record(keys, value)), []);
  assert.match(schemaViolations('Loose', z.looseRecord(keys, value)).join('\n'), /^Loose: a loose record/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { schemaViolations } from '../scripts/check-strings.ts';
import { LookupQuery } from '../src/grammar.ts';
import {
  LooseRecordControl, ProseStringControl, StrictRecordControl, UnboundedStringControl,
} from '../src/fixtures/schema-controls.ts';

test('S1: the schema walk rejects even an enum-keyed loose record', () => {
  assert.deepEqual(schemaViolations('Strict', StrictRecordControl), []);
  assert.match(schemaViolations('Loose', LooseRecordControl).join('\n'), /^Loose: a loose record/);
});

test('String schemas require finite length and reject prose, except for LookupQuery', () => {
  assert.match(schemaViolations('Unbounded', UnboundedStringControl).join('\n'), /maximum length/);
  const violations = schemaViolations('Prose', ProseStringControl).join('\n');
  assert.match(violations, /requires an anchored pattern/);
  assert.match(violations, /accepts a prose probe/);
  assert.deepEqual(schemaViolations('LookupQuery', LookupQuery), []);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { schemaViolations } from '../scripts/check-strings.ts';
import { CliDone } from '../src/cli.ts';
import { parseOutput } from '../src/outputs.ts';
import { GroupSlug, LookupQuery } from '../src/grammar.ts';
import {
  LooseRecordControl, MisplacedReasoningControl, ProseStringControl, StrictRecordControl, UnboundedStringControl,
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
  assert.deepEqual(schemaViolations('LookupQuery', LookupQuery, 'input'), []);
});

test('Input-only and operator-only grammars cannot escape through output wrappers', () => {
  const wrapped = CliDone.extend({ echo: LookupQuery.optional().array() }).and(CliDone);
  assert.match(schemaViolations('Wrapped', wrapped).join('\n'), /not a reviewed grammar for this position/);
  assert.match(schemaViolations('Public', GroupSlug).join('\n'), /not a reviewed grammar for this position/);
  assert.deepEqual(schemaViolations('Operator', GroupSlug, 'admin'), []);
});

test('S10 permits the same grammar object only at the individual review path', () => {
  assert.deepEqual(schemaViolations('ReviewsOutput', MisplacedReasoningControl), [
    'ReviewsOutput.other.reasoning: S10 is not allowed at this path',
    'ReviewsOutput.input: S10 is not allowed at this path',
  ]);
});

test('Output parsing requires the registered schema object even when a clone parses the same values', () => {
  assert.deepEqual(parseOutput(CliDone, { contract: 2 }), { contract: 2 });
  assert.throws(() => parseOutput(CliDone.extend({}), { contract: 2 }), { code: 'internal' });
});

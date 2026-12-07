// Proves that this Node runs TypeScript across pnpm workspace links with no flag
// and no build step (docs/spec.md sections 2.4 and 15.2 F).
//
// Node refuses to strip types from a file under a `node_modules` path. A
// workspace link is a symlink that resolves to the package's real directory, so
// the import below works only if that holds on this machine. The script also
// loads the fixtures entry point (a JSON import attribute across the link) and
// checks that the fixture snapshot and every canned output parse with their own
// schemas, and that the review schema refuses unknown keys.
//
// Run with `pnpm verify:workspace`. It prints one line per check and exits 1 on
// the first failure.

import { fileURLToPath } from 'node:url';
import { relative, sep } from 'node:path';

import { CONTRACT_VERSION, INPUT_JSON_SCHEMAS, ReviewInput } from '@wom/contract';
import { CANNED_OUTPUTS } from '@wom/contract/fixtures';

function fail(check: string): never {
  console.error(`verify:workspace failed: ${check}`);
  process.exit(1);
}

const root = fileURLToPath(new URL('..', import.meta.url));

console.log(`CONTRACT_VERSION ${CONTRACT_VERSION}`);
if (CONTRACT_VERSION !== 2) fail('CONTRACT_VERSION is not 2');

// 1. The workspace links resolve to TypeScript sources outside node_modules.
for (const specifier of ['@wom/contract', '@wom/contract/fixtures']) {
  const resolved = relative(root, fileURLToPath(import.meta.resolve(specifier))).split(sep).join('/');
  if (resolved.startsWith('..') || resolved.split('/').includes('node_modules') || !resolved.endsWith('.ts')) {
    fail(`${specifier} did not resolve to a TypeScript source outside node_modules`);
  }
  console.log(`workspace link ${specifier} -> ${resolved}`);
}

// 2. The fixture snapshot and every canned output parse with their own schemas.
for (const { name, schema, value } of CANNED_OUTPUTS) {
  if (!schema.safeParse(value).success) fail(`the canned ${name} does not parse with its own schema`);
}
console.log(`fixtures ${CANNED_OUTPUTS.length} canned outputs parse with their own schemas`);

// 3. The JSON Schema of ReviewInput refuses unknown keys, both as zod emits it by
//    default and in the form the MCP tools advertise.
if (ReviewInput.toJSONSchema().additionalProperties !== false) {
  fail('the JSON Schema of ReviewInput does not set additionalProperties to false');
}
for (const [operation, jsonSchema] of Object.entries(INPUT_JSON_SCHEMAS)) {
  if (jsonSchema.additionalProperties !== false) fail(`the input JSON Schema of ${operation} does not set additionalProperties to false`);
}
console.log('json schema additionalProperties is false for ReviewInput and for every operation input');

console.log('verify:workspace ok');

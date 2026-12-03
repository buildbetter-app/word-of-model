// `pnpm check:strings` (docs/spec.md section 3.12).
//
// Rule 1. The zod string factory may be called in one file only,
// packages/contract/src/grammar.ts. Every other source file in the repository is
// scanned for a call to it.
//
// Rule 2. Every schema exported by @wom/contract is walked. The walk fails on
// anything that could hold free text or unknown keys: the any and unknown
// schemas, an object that is not strict (a stripping object, a loose object, a
// catchall, a passthrough), a loose record or record without enum keys, and a
// string schema without a pattern anchored at both ends. It also fails closed:
// a schema kind that is not on the list below is a violation, so an opaque kind
// (custom, lazy, transform and the like) cannot slip in unseen.
//
// The specification allows two exemptions by name, the values of
// `VocabOutput.definitions` and `VocabOutput.review_schema`. This contract needs
// neither: `VocabOutput` compares both against contract constants literally, so
// the walk has no exemption at all.
//
// Exit code 0 when both rules hold, 1 otherwise. Violations are printed as
// repository-relative paths and schema paths; file contents are never printed.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as contractExports from '../src/index.ts';
import * as fixtureExports from '../src/fixtures/index.ts';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

// ---------------------------------------------------------------------------
// Rule 1
// ---------------------------------------------------------------------------

const GRAMMAR_FILE = 'packages/contract/src/grammar.ts';
const SOURCE_EXTENSIONS = ['.ts', '.mts', '.cts', '.tsx', '.js', '.mjs', '.cjs'];
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', 'dist', '.cache', 'coverage', 'artifacts']);

// The patterns are assembled from parts so that this file does not contain the
// text it searches for.
const FACTORY = 'string';
// White space, including a line break, may sit between the parts of a call, so
// each file is searched as a whole and not line by line.
const FORBIDDEN_CALLS: readonly RegExp[] = [
  // The factory called on the zod namespace, with or without `coerce`.
  new RegExp(`\\bz\\s*\\.\\s*(coerce\\s*\\.\\s*)?${FACTORY}\\s*\\(`, 'g'),
  // The factory imported by name from zod.
  new RegExp(`import\\s*(type\\s*)?\\{[^}]*\\b${FACTORY}\\b[^}]*\\}\\s*from\\s*['"]zod`, 'g'),
];

function sourceFiles(directory: string, found: string[] = []): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) sourceFiles(path, found);
    } else if (entry.isFile() && SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) {
      found.push(path);
    }
  }
  return found;
}

function checkFactoryCalls(): { scanned: number; violations: string[] } {
  const violations: string[] = [];
  const files = sourceFiles(ROOT);
  for (const file of files) {
    const name = relative(ROOT, file).split(sep).join('/');
    if (name === GRAMMAR_FILE) continue;
    const text = readFileSync(file, 'utf8');
    for (const pattern of FORBIDDEN_CALLS) {
      for (const match of text.matchAll(pattern)) {
        const line = text.slice(0, match.index).split('\n').length;
        violations.push(`${name}:${line}: a string schema is created outside ${GRAMMAR_FILE}`);
      }
    }
  }
  return { scanned: files.length, violations };
}

// ---------------------------------------------------------------------------
// Rule 2
// ---------------------------------------------------------------------------

type Def = { type?: unknown; [key: string]: unknown };
type SchemaLike = { _zod: { def: Def } };

function isSchema(value: unknown): value is SchemaLike {
  if (typeof value !== 'object' || value === null || !('_zod' in value)) return false;
  const internals = (value as { _zod: unknown })._zod;
  return typeof internals === 'object' && internals !== null && 'def' in internals;
}

/** Schema kinds with no children that cannot hold free text. */
const SAFE_LEAVES = new Set(['number', 'boolean', 'null', 'enum', 'literal']);
/** Wrappers whose one child is `innerType`. */
const WRAPPERS = new Set(['nullable', 'optional', 'default', 'readonly']);

function hasAnchoredPattern(def: Def): boolean {
  const checks = Array.isArray(def.checks) ? def.checks : [];
  return checks.some((check: unknown) => {
    if (!isSchema(check)) return false;
    const pattern = check._zod.def.pattern;
    return (
      check._zod.def.check === 'string_format' &&
      pattern instanceof RegExp &&
      pattern.source.startsWith('^') &&
      pattern.source.endsWith('$') &&
      !pattern.multiline
    );
  });
}

function walk(schema: unknown, path: string, violations: string[], seen: Set<unknown>): void {
  if (!isSchema(schema)) {
    violations.push(`${path}: not a schema`);
    return;
  }
  if (seen.has(schema)) return;
  seen.add(schema);

  const def = schema._zod.def;
  const kind = typeof def.type === 'string' ? def.type : 'unknown kind';

  if (SAFE_LEAVES.has(kind)) return;

  if (kind === 'string') {
    if (!hasAnchoredPattern(def)) violations.push(`${path}: a string schema with neither an anchored pattern nor an enum`);
    return;
  }

  if (WRAPPERS.has(kind)) {
    walk(def.innerType, path, violations, seen);
    return;
  }

  if (kind === 'object') {
    const catchall = def.catchall;
    if (catchall === undefined) {
      violations.push(`${path}: an object that strips unknown keys; every object schema is a strict object`);
    } else if (!isSchema(catchall) || catchall._zod.def.type !== 'never') {
      violations.push(`${path}: a loose object, a catchall or a passthrough`);
    }
    for (const [key, child] of Object.entries((def.shape ?? {}) as Record<string, unknown>)) {
      walk(child, `${path}.${key}`, violations, seen);
    }
    return;
  }

  if (kind === 'record') {
    if (def.mode !== undefined && def.mode !== 'strict') {
      violations.push(`${path}: a loose record or an unsupported record mode`);
    }
    const keyType = def.keyType;
    if (!isSchema(keyType) || keyType._zod.def.type !== 'enum') {
      violations.push(`${path}: a record whose key schema is not an enum`);
    }
    walk(def.valueType, `${path}.<value>`, violations, seen);
    return;
  }

  if (kind === 'array') {
    walk(def.element, `${path}[]`, violations, seen);
    return;
  }

  if (kind === 'tuple') {
    const items = Array.isArray(def.items) ? def.items : [];
    items.forEach((item: unknown, index: number) => walk(item, `${path}[${index}]`, violations, seen));
    if (def.rest !== undefined && def.rest !== null) walk(def.rest, `${path}[rest]`, violations, seen);
    return;
  }

  if (kind === 'union') {
    const options = Array.isArray(def.options) ? def.options : [];
    options.forEach((option: unknown, index: number) => walk(option, `${path}|${index}`, violations, seen));
    return;
  }

  violations.push(`${path}: the schema kind "${kind}" is not allowed in the contract`);
}

export function schemaViolations(name: string, schema: unknown): string[] {
  const violations: string[] = [];
  // A fresh `seen` per export, so a shared schema is reported under every name that reaches it.
  walk(schema, name, violations, new Set());
  return violations;
}

function checkSchemas(): { walked: number; violations: string[] } {
  const violations: string[] = [];
  let walked = 0;
  for (const exports of [contractExports, fixtureExports] as Record<string, unknown>[]) {
    for (const [name, value] of Object.entries(exports)) {
      if (!isSchema(value)) continue;
      walked += 1;
      violations.push(...schemaViolations(name, value));
    }
  }
  return { walked, violations };
}

// ---------------------------------------------------------------------------

if (import.meta.main) {
  const factoryCalls = checkFactoryCalls();
  const schemas = checkSchemas();
  const violations = [...factoryCalls.violations, ...schemas.violations];

  for (const violation of violations) console.error(violation);

  console.log(`check:strings rule 1: scanned ${factoryCalls.scanned} source files, ${factoryCalls.violations.length} violations`);
  console.log(`check:strings rule 2: walked ${schemas.walked} exported schemas, ${schemas.violations.length} violations`);

  if (schemas.walked === 0) {
    console.error('check:strings failed: no exported schema was found to walk');
    process.exit(1);
  }
  if (violations.length > 0) {
    console.error('check:strings failed');
    process.exit(1);
  }
  console.log('check:strings ok');
}

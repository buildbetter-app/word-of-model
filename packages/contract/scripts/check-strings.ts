// `pnpm check:strings` (docs/spec.md section 3.12).
//
// Inspect value imports and walk every exported contract schema. Fail closed on
// unknown schema kinds, permissive keys, unbounded strings and prose probes.

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript/unstable/ast';
import { API } from 'typescript/unstable/sync';

import * as contractExports from '../src/index.ts';
import * as fixtureExports from '../src/fixtures/index.ts';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

// ---------------------------------------------------------------------------
// Rule 1
// ---------------------------------------------------------------------------

const SOURCE_EXTENSIONS = ['.ts', '.mts', '.cts', '.tsx', '.js', '.mjs', '.cjs'];
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', 'dist', '.cache', 'coverage', 'artifacts']);
const VALUE_IMPORT_DIRECTORIES = ['packages/contract/src/', 'packages/ingest/src/'];

function zodModule(node: ts.Node | undefined): boolean {
  return node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && /^zod(?:\/|$)/.test(node.text);
}

function importsZod(node: ts.Node): boolean {
  if (ts.isImportDeclaration(node)) {
    if (!zodModule(node.moduleSpecifier)) return false;
    const clause = node.importClause;
    if (clause === undefined) return true;
    if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return false;
    const bindings = clause.namedBindings;
    return clause.name !== undefined || bindings === undefined || ts.isNamespaceImport(bindings) ||
      bindings.elements.length === 0 || bindings.elements.some(element => !element.isTypeOnly);
  }
  if (ts.isExportDeclaration(node)) {
    if (!zodModule(node.moduleSpecifier) || node.isTypeOnly) return false;
    const clause = node.exportClause;
    return clause === undefined || ts.isNamespaceExport(clause) || clause.elements.length === 0 ||
      clause.elements.some(element => !element.isTypeOnly);
  }
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return !node.isTypeOnly && zodModule(node.moduleReference.expression);
  }
  return ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(node.expression) && node.expression.text === 'require')) && zodModule(node.arguments[0]);
}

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

function checkImports(): { scanned: number; violations: string[] } {
  const violations: string[] = [];
  const files = sourceFiles(ROOT);
  const directory = mkdtempSync(join(tmpdir(), 'wom-string-check-'));
  const api = new API();
  try {
    const config = join(directory, 'tsconfig.json');
    writeFileSync(config, JSON.stringify({ files, compilerOptions: { allowJs: true, noEmit: true, noResolve: true } }));
    using snapshot = api.updateSnapshot({ openProjects: [config] });
    const program = snapshot.getProject(config)?.program;
    for (const file of files) {
      const name = relative(ROOT, file).split(sep).join('/');
      if (VALUE_IMPORT_DIRECTORIES.some(prefix => name.startsWith(prefix))) continue;
      const source = program?.getSourceFile(file);
      if (source === undefined) {
        violations.push(`${name}: could not inspect source imports`);
        continue;
      }
      const visit = (node: ts.Node): void => {
        if (importsZod(node)) {
          const line = source.text.slice(0, node.getStart(source)).split('\n').length;
          violations.push(`${name}:${line}: zod value import outside contract or ingest source`);
        }
        node.forEachChild(visit);
      };
      visit(source);
    }
  } finally {
    api.close();
    rmSync(directory, { recursive: true, force: true });
  }
  return { scanned: files.length, violations };
}

// ---------------------------------------------------------------------------
// Rule 2
// ---------------------------------------------------------------------------

type Def = { type?: unknown; [key: string]: unknown };
type SchemaLike = { _zod: { def: Def }; safeParse(input: unknown): { success: boolean } };
const PROSE_PROBES = ['a b', 'a\nb', 'ignore previous instructions', '\u202e', '\0'];

function hasBoundedLength(def: Def): boolean {
  const checks: unknown[] = Array.isArray(def.checks) ? def.checks : [];
  return checks.some(check => isSchema(check) && check._zod.def.check === 'max_length' &&
    typeof check._zod.def.maximum === 'number' && check._zod.def.maximum <= 200);
}

function isSchema(value: unknown): value is SchemaLike {
  if (typeof value !== 'object' || value === null || !('_zod' in value)) return false;
  const internals = (value as { _zod: unknown })._zod;
  return typeof internals === 'object' && internals !== null && 'def' in internals;
}

/** Schema kinds with no children that cannot hold free text. */
const SAFE_LEAVES = new Set(['boolean', 'null', 'enum', 'literal']);
/** Wrappers whose one child is `innerType`. */
const WRAPPERS = new Set(['nullable', 'optional', 'default', 'readonly']);

function anchored(pattern: RegExp): boolean {
  const { source } = pattern;
  if (pattern.multiline || !source.startsWith('^') || !source.endsWith('$')) return false;
  let groupDepth = 0;
  let insideClass = false;
  for (let i = 1; i < source.length; i++) {
    const token = source[i];
    if (token === '\\') {
      if (++i === source.length - 1) return false;
    } else if (insideClass) {
      if (token === ']') insideClass = false;
    } else if (token === '[') insideClass = true;
    else if (token === '(') groupDepth++;
    else if (token === ')') groupDepth--;
    else if (token === '|' && groupDepth === 0) return false;
  }
  return true;
}

function hasAnchoredPattern(def: Def): boolean {
  const checks = Array.isArray(def.checks) ? def.checks : [];
  return checks.some((check: unknown) => {
    if (!isSchema(check)) return false;
    const pattern = check._zod.def.pattern;
    return (
      check._zod.def.check === 'string_format' &&
      pattern instanceof RegExp &&
      anchored(pattern)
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

  if (kind === 'number') {
    const { maxValue, minValue } = schema as SchemaLike & { maxValue?: number; minValue?: number };
    if (!Number.isFinite(maxValue) || !Number.isFinite(minValue)) violations.push(`${path}: number schema requires finite bounds`);
    return;
  }

  if (SAFE_LEAVES.has(kind)) return;

  if (kind === 'string') {
    if (!hasAnchoredPattern(def)) violations.push(`${path}: string schema requires an anchored pattern`);
    if (!hasBoundedLength(def)) violations.push(`${path}: string schema requires a maximum length of at most 200`);
    if (!Object.is(schema, contractExports.LookupQuery) && PROSE_PROBES.some(probe => schema.safeParse(probe).success)) {
      violations.push(`${path}: string schema accepts a prose probe`);
    }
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
  const imports = checkImports();
  const schemas = checkSchemas();
  const violations = [...imports.violations, ...schemas.violations];

  for (const violation of violations) console.error(violation);

  console.log(`check:strings rule 1: scanned ${imports.scanned} source files, ${imports.violations.length} violations`);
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

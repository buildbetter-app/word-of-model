// Check the reviewed contract grammar identities, schema roots and source boundaries.
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as ts from 'typescript/unstable/ast';
import { API } from 'typescript/unstable/sync';

import * as agentStrings from '../src/agent-strings.ts';
import * as contractExports from '../src/index.ts';
import * as fixtureExports from '../src/fixtures/index.ts';
import * as grammar from '../src/grammar.ts';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

// ---------------------------------------------------------------------------
// Rule 1
// ---------------------------------------------------------------------------

const SOURCE_EXTENSIONS = /\.[cm]?[jt]sx?$/;
const SKIPPED = new Set([
  'node_modules', '.git', 'dist', '.cache', 'coverage', 'artifacts', 'e2e/artifacts', 'e2e/node_modules',
  ...['catalog', 'cli', 'contract', 'ingest', 'mcp', 'service'].flatMap(pkg => [
    `packages/${pkg}/node_modules`, `packages/${pkg}/artifacts`,
  ]),
]);
const relativeName = (file: string) => relative(ROOT, file).split(sep).join('/');
const contractSource = (name: string) => name.startsWith('packages/contract/src/');
const ingestSource = (name: string) => name.startsWith('packages/ingest/src/');
const productSource = /^packages\/(cli|service|mcp|catalog)\/src\//;

function stringValue(node: ts.Node | undefined): string | undefined {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
}

function zodPath(value: string): boolean {
  return /(?:^|[\\/])(?:node_modules[\\/]zod|\.pnpm[\\/]zod@[^\\/]+)(?:[\\/]|$)/.test(value);
}

function importsZod(specifier: string, file: string): boolean {
  if (/^zod(?:\/|$)/.test(specifier) || zodPath(specifier)) return true;
  try {
    const local = specifier.startsWith('file:') ? fileURLToPath(specifier) :
      /^[./]/.test(specifier) ? resolve(dirname(file), specifier) : undefined;
    if (local !== undefined && zodPath(realpathSync(local))) return true;
  } catch {
    // A non-existent literal may still name an installed package below.
  }
  try {
    const manifest = findPackageJSON(specifier, pathToFileURL(file));
    return manifest !== undefined && (zodPath(manifest) || JSON.parse(readFileSync(manifest, 'utf8')).name === 'zod');
  } catch {
    return false;
  }
}

function sourceFiles(directory: string, found: string[], violations: string[]): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    const name = relativeName(path);
    if (SKIPPED.has(name)) continue;
    if (entry.isDirectory()) sourceFiles(path, found, violations);
    else if (entry.isSymbolicLink()) violations.push(`${name}: source tree symlinks must be reviewed explicitly`);
    else if (entry.isFile() && SOURCE_EXTENSIONS.test(entry.name)) found.push(path);
  }
}

// Ingest may use Zod for parsing untrusted upstream input. It can neither
// export an ingest-created schema nor introduce a new unreviewed file writer.
// The three public files share the sole contract-validated writer. Other writes
// below are scratch downloads, guarded extraction, or an atomic rename.
const ingestWrites: Readonly<Record<string, readonly string[]>> = {
  'archive.ts': ["writeFileSync(join(directory, row.name), file, { flag: 'wx', mode: 0o600 })"],
  'terminal-git.ts': ["writeFileSync(join(directory, name), bytes, { flag: 'wx', mode: 0o600 })"],
  'sources.ts': ["open(destination, 'wx', 0o600)", 'handle.writeFile(chunk.value)'],
  'main.ts': ['copyFileSync(source, archive)', 'renameSync(directory, join(rawCache, terminalRevision))'],
  'publication.ts': [
    "writeFileSync(temporary, contents, { mode, flag: 'wx' })",
    'renameSync(temporary, path)',
    'writeAtomic(join(root, path), jsonText(parseOutput(schema, value)), 0o644)',
    "writeAtomic(join(cache, localReports[name]), contents, name === 'summary' ? 0o644 : 0o600)",
  ],
};
const readAndScratchFs = new Set(['lstatSync', 'mkdirSync', 'mkdtempSync', 'readFileSync', 'rmSync', 'statSync']);
const schemaMethods = new Set([
  'extend', 'safeExtend', 'merge', 'pick', 'omit', 'partial', 'required', 'transform', 'refine', 'superRefine',
  'passthrough', 'strip', 'strict', 'catchall', 'overwrite', 'nullable', 'optional', 'nullish', 'or', 'and',
  'default', 'prefault', 'clone', 'unwrap', 'describe', 'meta',
]);

function checkImports(): { scanned: number; violations: string[] } {
  const violations: string[] = [];
  const files: string[] = [];
  sourceFiles(ROOT, files, violations);
  const directory = mkdtempSync(join(tmpdir(), 'wom-string-check-'));
  const api = new API();
  const { operations, service, cli, admin, publication, values } = contractExports.OUTPUT_SCHEMAS;
  const operationOutputs = Object.values(operations).map(({ output }) => output);
  const publicOutputs = new Set<unknown>([...operationOutputs, ...Object.values(service)]);
  const registeredOutputs = new Set<unknown>([
    ...publicOutputs, ...Object.values(cli), ...Object.values(admin), ...Object.values(publication), ...Object.values(values),
  ]);
  const namesOf = (schemas: Set<unknown>) => new Set(
    Object.entries(contractExports).filter(([, schema]) => schemas.has(schema)).map(([name]) => name),
  );
  const allowedIds = namesOf(registeredOutputs);
  const publicIds = namesOf(publicOutputs);
  try {
    const config = join(directory, 'tsconfig.json');
    writeFileSync(config, JSON.stringify({ files, compilerOptions: { allowJs: true, noEmit: true, noResolve: true } }));
    using snapshot = api.updateSnapshot({ openProjects: [config] });
    const program = snapshot.getProject(config)?.program;
    for (const file of files) {
      const name = relativeName(file);
      const source = program?.getSourceFile(file);
      if (source === undefined) {
        violations.push(`${name}: could not inspect source imports`);
        continue;
      }
      const allowedZod = contractSource(name) || ingestSource(name);
      const ingest = ingestSource(name);
      const runtime = productSource.test(name);
      const writes = new Set(ingestWrites[name.slice('packages/ingest/src/'.length)] ?? []);
      const fsWriters = new Set<string>();
      const outputs = new Set<string>();
      const publicSchemas = new Set<string>();
      const checkedReferences = new Set<ts.Node>();
      const zodBindings = new Set<string>();
      const sourceText = source.text;
      const text = (node: ts.Node) => sourceText.slice(node.getStart(source), node.end);
      function report(node: ts.Node, message: string): void {
        violations.push(`${name}:${sourceText.slice(0, node.getStart(source)).split('\n').length}: ${message}`);
      }
      function checkModule(specifier: ts.Node | undefined, node: ts.Node, reexport = false): void {
        const value = stringValue(specifier);
        if (value === undefined) {
          report(node, 'module loader requires a literal specifier');
          return;
        }
        if (ingest && !ts.isImportDeclaration(node) && /^(?:node:)?fs(?:\/promises)?$/.test(value)) {
          report(node, 'ingest uses explicit filesystem imports');
        }
        if ((!allowedZod || reexport) && importsZod(value, file)) report(node, 'zod import or re-export is outside the schema boundary');
      }
      function checkCall(node: ts.CallExpression): void {
        const callee = node.expression;
        const spelling = text(callee);
        const method = ts.isPropertyAccessExpression(callee) ? callee.name.text :
          ts.isElementAccessExpression(callee) ? stringValue(callee.argumentExpression) : undefined;
        if (callee.kind === ts.SyntaxKind.ImportKeyword || spelling === 'require' || method === 'require') {
          checkModule(node.arguments[0], node);
          checkedReferences.add(callee);
          if (ts.isPropertyAccessExpression(callee)) checkedReferences.add(callee.name);
        }
        if (method === 'createRequire' || (ingest && method === 'getBuiltinModule')) report(node, 'unreviewed module loader');
        if (runtime && method !== undefined && schemaMethods.has(method)) report(node, 'schema construction belongs in the contract');
        if (runtime && spelling === 'parseOutput') {
          const argument = node.arguments[0];
          const schema = argument === undefined ? '' : text(argument);
          const forwarded = schema === 'schema' && (name === 'packages/service/src/app.ts' || name === 'packages/mcp/src/tools.ts');
          if (!outputs.has(schema) && !forwarded) report(node, 'parseOutput requires a walked contract schema');
        }
        if (name === 'packages/service/src/app.ts' && spelling === 'respond') {
          if (!node.arguments[1] || !publicSchemas.has(text(node.arguments[1]))) report(node, 'respond requires a walked contract schema');
        }
        if (name === 'packages/mcp/src/tools.ts' && spelling === 'toolHandler' &&
            (!node.arguments[0] || !/^OPERATION_SCHEMAS\.(lookup|getBenchmarks|getReviews|submitReview)$/.test(text(node.arguments[0])))) {
          report(node, 'toolHandler requires an operation from the walked registry');
        }
        if (name === 'packages/mcp/src/tools.ts' && spelling === 'respond') {
          const arg = node.arguments[0];
          if (!arg || (!outputs.has(text(arg)) && text(arg) !== 'schemas.output')) report(node, 'respond requires a walked contract schema');
        }
        if (ingest && (fsWriters.has(spelling) || spelling === 'writeAtomic' || method === 'writeFile')) {
          checkedReferences.add(callee);
          if (!writes.delete(text(node))) report(node, 'use the validated publication writer or a reviewed scratch write');
        }
      }
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement)) continue;
        const specifier = stringValue(statement.moduleSpecifier);
        const clause = statement.importClause;
        const bindings = clause?.namedBindings;
        if (specifier === undefined) continue;
        if (allowedZod && importsZod(specifier, file)) {
          if (clause?.name) zodBindings.add(clause.name.text);
          if (bindings && ts.isNamespaceImport(bindings)) zodBindings.add(bindings.name.text);
          if (bindings && ts.isNamedImports(bindings)) bindings.elements.forEach(element => zodBindings.add(element.name.text));
        }
        if (specifier === '@wom/contract' && bindings && ts.isNamedImports(bindings)) {
          for (const element of bindings.elements) {
            const imported = element.propertyName?.text ?? element.name.text;
            if (allowedIds.has(imported)) outputs.add(element.name.text);
            if (publicIds.has(imported)) publicSchemas.add(element.name.text);
            if (runtime && imported === 'parseOutput' && element.name.text !== imported) report(statement, 'keep the parseOutput boundary explicit');
          }
        }
        if (ingest && /^(?:node:)?fs(?:\/promises)?$/.test(specifier)) {
          if (!bindings || !ts.isNamedImports(bindings) || clause?.name) {
            report(statement, 'ingest uses explicit filesystem imports');
          } else for (const binding of bindings.elements) {
            const imported = binding.propertyName?.text ?? binding.name.text;
            if (readAndScratchFs.has(imported)) continue;
            if (![...writes].some(call => call.startsWith(imported + '(')) || binding.name.text !== imported) {
              report(statement, 'unreviewed ingest filesystem writer');
            }
            fsWriters.add(binding.name.text);
            checkedReferences.add(binding.name);
          }
        }
      }
      const visit = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node)) checkModule(node.moduleSpecifier, node);
        else if (ts.isExportDeclaration(node)) {
          if (node.moduleSpecifier) checkModule(node.moduleSpecifier, node, true);
          else if (node.exportClause && ts.isNamedExports(node.exportClause)) {
            if (ingest || node.exportClause.elements.some(element => zodBindings.has(element.propertyName?.text ?? element.name.text))) {
              report(node, 'schema-producing bindings must stay in their defining module');
            }
          }
        } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
          checkModule(node.moduleReference.expression, node);
        } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
          checkModule(node.argument.literal, node);
        } else if (ts.isCallExpression(node)) checkCall(node);
        else if (ts.isIdentifier(node) && node.text === 'createRequire') report(node, 'createRequire is outside the module loading boundary');
        else if (ts.isIdentifier(node) && node.text === 'require' && !checkedReferences.has(node)) report(node, 'require must be called directly with a literal specifier');
        else if (ingest && ts.isIdentifier(node) && fsWriters.has(node.text) && !checkedReferences.has(node)) {
          report(node, 'ingest filesystem writers must be used at their reviewed call sites');
        } else if (ingest && ts.isVariableStatement(node) && node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
          for (const declaration of node.declarationList.declarations) {
            if (declaration.initializer && [...zodBindings].some(binding => text(declaration.initializer!).startsWith(binding + '.'))) {
              report(node, 'ingest schemas are private input parsers');
            }
          }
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

type Def = { type?: unknown; [key: string]: unknown };
type SchemaLike = { _zod: { def: Def }; safeParse(input: unknown): { success: boolean } };
const PROSE_PROBES = ['a b', 'a\nb', 'ignore previous instructions', '\u202e', '\0'];

function hasBoundedLength(def: Def, maximum = 200): boolean {
  const checks: unknown[] = Array.isArray(def.checks) ? def.checks : [];
  return checks.some(check => isSchema(check) && check._zod.def.check === 'max_length' &&
    typeof check._zod.def.maximum === 'number' && check._zod.def.maximum <= maximum);
}

function isSchema(value: unknown): value is SchemaLike {
  if (typeof value !== 'object' || value === null || !('_zod' in value)) return false;
  const internals = (value as { _zod: unknown })._zod;
  return typeof internals === 'object' && internals !== null && 'def' in internals;
}

/** Schema kinds with no children that cannot hold free text. */
const SAFE_LEAVES = new Set(['boolean', 'null']);
type Scope = 'output' | 'input' | 'admin';
const OUTPUT_GRAMMARS = [
  grammar.LabId, grammar.ModelSlug, grammar.ModelId, grammar.HarnessId, grammar.BenchmarkId,
  grammar.Version, grammar.IsoDate, grammar.PartialDate, grammar.Month, grammar.CatalogVersion, grammar.Revision,
  grammar.ReporterId, grammar.ReviewId, grammar.ReporterToken, grammar.ServiceUrl, grammar.RefreshHashPrefix, grammar.ListenAddress,
];
const ADMIN_GRAMMARS = [grammar.GroupSlug, grammar.InviteCode];
const INPUT_GRAMMARS = [
  grammar.IdempotencyKey, grammar.LookupQuery, grammar.ProviderKey, grammar.UpstreamKey,
  grammar.ReviewModelId, grammar.ReviewHarnessId,
];
const inputRoots = new Set([
  'LookupInput', 'BenchmarksInput', 'ReviewsInput', 'ReviewInput', 'RegisterInput', 'TokenRotateInput',
  'ClientConfig', 'ClientCredential', 'IdempotencyKey', 'LookupQuery', 'ProviderKey', 'UpstreamKey',
  'ReviewModelId', 'ReviewHarnessId',
]);
const adminRoots = new Set(['InviteCreated', 'InviteList', 'ReporterList', 'GroupSlug', 'InviteCode']);

function stringLeaves(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(stringLeaves);
  return [];
}

const STATIC_STRINGS = new Set([
  ...stringLeaves(agentStrings), ...stringLeaves(contractExports.ENUMS), ...stringLeaves(contractExports.DEFINITIONS),
  ...contractExports.URLS, ...Object.values(contractExports.REVIEW_FIELD_DESCRIPTIONS), ...Object.keys(contractExports.REVIEW_FIELD_DESCRIPTIONS),
  // Zod's exact ReviewInput JSON Schema, part of VOCAB. Pattern text comes
  // only from the reviewed grammar objects, not from the generated output.
  'https://json-schema.org/draft/2020-12/schema', 'object', 'array', 'boolean', 'integer', 'null', 'string',
  ...[...OUTPUT_GRAMMARS, ...ADMIN_GRAMMARS, ...INPUT_GRAMMARS, grammar.ReviewReasoning].flatMap(schema => {
    const checks = (schema._zod.def as Def).checks;
    return Array.isArray(checks) ? checks.flatMap(check => {
      const pattern = isSchema(check) ? check._zod.def.pattern : null;
      return pattern instanceof RegExp ? [pattern.source] : [];
    }) : [];
  }),
]);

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

const REASONING_OUTPUT_PATHS = new Set([
  'ReviewsOutput.reviews[].reasoning', 'OPERATION_SCHEMAS.getReviews.output.reviews[].reasoning',
  'fixture.ReviewsOutput.reviews[].reasoning',
]);
const REASONING_INPUT_PATHS = new Set(['ReviewInput.reasoning', 'OPERATION_SCHEMAS.submitReview.input.reasoning']);
const REASONING_VALID_PROBE = 'The reviewer found the model clear and careful.';
const REASONING_INVALID_PROBES = [
  'Too short.',
  'The reviewer found the model clear and careful.\n',
  ' The reviewer found the model clear and careful.',
  'The  reviewer found the model clear and careful.',
  ...['<tag>', 'www.example.com', 'aa/bb/cc', 'a'.repeat(41), 'a'.repeat(19) + '1', 'café', ('word '.repeat(201)).trim()]
    .map(value => `${REASONING_VALID_PROBE} ${value}`),
];

function walk(schema: unknown, path: string, scope: Scope, violations: string[], ancestors: Set<unknown>): void {
  if (ancestors.has(schema)) {
    violations.push(`${path}: recursive schemas are not walked`);
    return;
  }
  ancestors.add(schema);
  walkNode(schema, path, scope, violations, ancestors);
  ancestors.delete(schema);
}

function walkNode(schema: unknown, path: string, scope: Scope, violations: string[], seen: Set<unknown>): void {
  if (!isSchema(schema)) {
    violations.push(`${path}: not a schema`);
    return;
  }
  if (Object.is(schema, grammar.ReviewReasoning) || Object.is(schema, grammar.ReviewReasoningInput)) {
    const output = Object.is(schema, grammar.ReviewReasoning);
    const allowed = output ? scope === 'output' && REASONING_OUTPUT_PATHS.has(path)
      : scope === 'input' && REASONING_INPUT_PATHS.has(path);
    if (!allowed) violations.push(`${path}: S10 is not allowed at this path`);
    if (output && (!hasAnchoredPattern(schema._zod.def) || !hasBoundedLength(schema._zod.def, 1000) ||
        !schema.safeParse(REASONING_VALID_PROBE).success ||
        REASONING_INVALID_PROBES.some(probe => schema.safeParse(probe).success))) {
      violations.push(`${path}: invalid S10 output grammar`);
    }
    return;
  }

  const def = schema._zod.def;
  if (Array.isArray(def.checks) && def.checks.some(check => isSchema(check) && check._zod.def.check === 'overwrite')) {
    violations.push(`${path}: output-changing overwrite checks are not allowed`);
  }
  const kind = typeof def.type === 'string' ? def.type : 'unknown kind';

  if (kind === 'number') {
    const { maxValue, minValue } = schema as SchemaLike & { maxValue?: number; minValue?: number };
    if (!Number.isFinite(maxValue) || !Number.isFinite(minValue)) violations.push(`${path}: number schema requires finite bounds`);
    return;
  }

  if (SAFE_LEAVES.has(kind)) return;

  if (kind === 'enum' || kind === 'literal') {
    const values = kind === 'enum' ? Object.values(def.entries as object) : def.values as unknown[];
    if (values.some(value => typeof value === 'string' && !STATIC_STRINGS.has(value))) {
      violations.push(`${path}: enum or literal has an unregistered string value`);
    }
    return;
  }

  if (kind === 'string') {
    const permitted = OUTPUT_GRAMMARS.some(allowed => Object.is(schema, allowed)) ||
      (scope !== 'output' && ADMIN_GRAMMARS.some(allowed => Object.is(schema, allowed))) ||
      (scope === 'input' && INPUT_GRAMMARS.some(allowed => Object.is(schema, allowed)));
    if (!permitted) violations.push(`${path}: string is not a reviewed grammar for this position`);
    if (!hasAnchoredPattern(def)) violations.push(`${path}: string schema requires an anchored pattern`);
    if (!hasBoundedLength(def)) violations.push(`${path}: string schema requires a maximum length of at most 200`);
    if (!(scope === 'input' && Object.is(schema, grammar.LookupQuery)) && PROSE_PROBES.some(probe => schema.safeParse(probe).success)) {
      violations.push(`${path}: string schema accepts a prose probe`);
    }
    return;
  }

  if (WRAPPERS.has(kind)) {
    if (kind === 'default' && scope !== 'input') violations.push(`${path}: output schemas cannot supply unchecked defaults`);
    walk(def.innerType, path, scope, violations, seen);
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
      walk(child, `${path}.${key}`, scope, violations, seen);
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
    } else walk(keyType, `${path}.<key>`, scope, violations, seen);
    walk(def.valueType, `${path}.<value>`, scope, violations, seen);
    return;
  }

  if (kind === 'array') {
    walk(def.element, `${path}[]`, scope, violations, seen);
    return;
  }

  if (kind === 'tuple') {
    const items = Array.isArray(def.items) ? def.items : [];
    items.forEach((item: unknown, index: number) => walk(item, `${path}[${index}]`, scope, violations, seen));
    if (def.rest !== undefined && def.rest !== null) walk(def.rest, `${path}[rest]`, scope, violations, seen);
    return;
  }

  if (kind === 'union') {
    const options = Array.isArray(def.options) ? def.options : [];
    options.forEach((option: unknown, index: number) => walk(option, `${path}|${index}`, scope, violations, seen));
    return;
  }

  if (kind === 'intersection') {
    walk(def.left, `${path}.left`, scope, violations, seen);
    walk(def.right, `${path}.right`, scope, violations, seen);
    return;
  }

  violations.push(`${path}: the schema kind "${kind}" is not allowed in the contract`);
}

export function schemaViolations(name: string, schema: unknown, scope: Scope = 'output'): string[] {
  const violations: string[] = [];
  walk(schema, name, scope, violations, new Set());
  return violations;
}

function checkSchemas(): { walked: number; violations: string[] } {
  const violations: string[] = [];
  const seen = { output: new Set<unknown>(), input: new Set<unknown>(), admin: new Set<unknown>() };
  let walked = 0;
  function visit(value: unknown, name: string, scope: Scope): void {
    if (value === null || typeof value !== 'object') return;
    if (isSchema(value)) {
      walked++;
      violations.push(...schemaViolations(name, value, scope));
      return;
    }
    if (seen[scope].has(value)) return;
    seen[scope].add(value);
    if (value instanceof Map) {
      let index = 0;
      for (const [key, entry] of value) {
        visit(key, `${name}[${index}].key`, scope);
        visit(entry, `${name}[${index++}].value`, scope);
      }
    } else if (Array.isArray(value) || [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
      for (const [key, entry] of Object.entries(value)) visit(entry, `${name}.${key}`, scope);
    }
  }

  // The same operation pair supplies the SDK, input validator and response
  // validator. The input exemption is attached to this slot only.
  const { operations, service, cli, admin, publication, values } = contractExports.OUTPUT_SCHEMAS;
  for (const [name, { input, output }] of Object.entries(operations)) {
    visit(output, `OPERATION_SCHEMAS.${name}.output`, 'output');
    visit(input, `OPERATION_SCHEMAS.${name}.input`, 'input');
  }
  for (const [name, group] of Object.entries({ service, cli, publication })) visit(group, name, 'output');
  visit(admin, 'admin', 'admin');
  for (const [name, value] of Object.entries(values)) visit(value, `values.${name}`, adminRoots.has(name) ? 'admin' : 'output');
  for (const { name, schema } of fixtureExports.CANNED_OUTPUTS) visit(schema, `fixture.${name}`, 'output');
  for (const exports of [contractExports, fixtureExports]) {
    for (const [name, value] of Object.entries(exports)) {
      if (name === 'OUTPUT_SCHEMAS' || name === 'OPERATION_SCHEMAS' || name === 'CANNED_OUTPUTS') continue;
      if ((name === 'ReviewReasoning' && value === grammar.ReviewReasoning) ||
          (name === 'ReviewReasoningInput' && value === grammar.ReviewReasoningInput)) continue; // Audited at the S10 paths.
      visit(value, name, inputRoots.has(name) ? 'input' : adminRoots.has(name) ? 'admin' : 'output');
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
  console.log(`check:strings rule 2: walked ${schemas.walked} schema roots, ${schemas.violations.length} violations`);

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

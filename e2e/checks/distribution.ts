import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const NAME = 'word-of-model';
const REGISTRY_NAME = 'io.github.buildbetter-app/word-of-model';
const DESCRIPTION = 'AI model and coding harness catalog, benchmarks, and public model reviews.';
const ENDPOINT = 'https://word-of-model.com/mcp';

// These are the distribution files with product metadata. MCP configs and
// marketplaces that do not accept metadata are checked separately below.
const productManifests = [
  ['server.json', []],
  ['gemini-extension.json', []],
  ['integrations/claude/.claude-plugin/plugin.json', []],
  ['.claude-plugin/marketplace.json', ['plugins', '0']],
  ['integrations/codex/plugin.json', []],
  ['integrations/cursor/.cursor-plugin/plugin.json', []],
] as const;

export function checkDistribution(root: string): void {
  function read(path: string): string {
    return readFileSync(join(root, path), 'utf8');
  }

  function json(path: string, ...keys: string[]): unknown {
    let value: unknown = JSON.parse(read(path));
    for (const key of keys) {
      assert(value && typeof value === 'object' && Object.hasOwn(value, key), `${path}: missing ${keys.join('.')}`);
      value = (value as Record<string, unknown>)[key];
    }
    return value;
  }

  const version = json('package.json', 'version');
  for (const [file, keys] of productManifests) {
    assert.equal(json(file, ...keys, 'version'), version, `${file}: version`);
    assert.equal(json(file, ...keys, 'description'), DESCRIPTION, `${file}: description`);
    assert.equal(json(file, ...keys, 'name'), file === 'server.json' ? REGISTRY_NAME : NAME, `${file}: name`);
  }
  assert.equal(json('.claude-plugin/marketplace.json', 'description'), DESCRIPTION);
  assert.equal(json('.cursor-plugin/marketplace.json', 'plugins', '0', 'description'), DESCRIPTION);

  assert.deepEqual(json('server.json', 'remotes'), [{
    type: 'streamable-http',
    url: ENDPOINT,
    headers: [{
      name: 'Authorization',
      description: 'Optional Authorization value in the form Bearer <token>.',
      isRequired: false,
      isSecret: true,
    }],
  }], 'server.json: remotes');
  assert.deepEqual(json('server.json', 'packages'), [{
    registryType: 'npm', identifier: NAME, version, transport: { type: 'stdio' },
    packageArguments: [{ type: 'positional', value: 'mcp', isRequired: true }],
  }], 'server.json: packages');

  const http = { type: 'http', url: ENDPOINT };
  const headers = { Authorization: 'Bearer ${WOM_TOKEN:-}' };
  const serverConfigs = [
    ['gemini-extension.json', 'mcpServers', { httpUrl: ENDPOINT, headers }],
    ['integrations/claude/.mcp.json', 'mcpServers', { ...http, headers }],
    ['integrations/codex/mcp.json', 'mcpServers', { type: 'streamable-http', url: ENDPOINT }],
    ['integrations/cursor/mcp.json', 'mcpServers', http],
    ['integrations/vscode/mcp.json', 'servers', http],
  ] as const;
  for (const [file, key, config] of serverConfigs) {
    assert.deepEqual(json(file, key), { [NAME]: config }, `${file}: server configuration`);
  }

  for (const [file, pluginSource, manifest] of [
    ['.claude-plugin/marketplace.json', './integrations/claude', '.claude-plugin/plugin.json'],
    ['.agents/plugins/marketplace.json', './integrations/codex', 'plugin.json'],
    ['.cursor-plugin/marketplace.json', './integrations/cursor', '.cursor-plugin/plugin.json'],
  ] as const) {
    assert.equal(json(file, 'name'), NAME, `${file}: marketplace name`);
    assert.equal(json(file, 'plugins', '0', 'name'), NAME, `${file}: plugin name`);
    const source = file === '.agents/plugins/marketplace.json'
      ? json(file, 'plugins', '0', 'source', 'path')
      : json(file, 'plugins', '0', 'source');
    assert.equal(source, pluginSource, `${file}: plugin source`);
    assert(existsSync(join(root, pluginSource, manifest)), `${file}: missing plugin manifest`);
  }
  const maintainers = json('glama.json', 'maintainers');
  assert(Array.isArray(maintainers) && maintainers.length > 0 && maintainers.every(name => typeof name === 'string' && name.length > 0));

  for (const file of ['README.md', 'docs/agents.md']) {
    const links = [...read(file).matchAll(/https:\/\/vscode\.dev\/redirect\?url=([^\s)`]+)/g)];
    assert.equal(links.length, 1, `${file}: expected one VS Code install link`);
    const uri = decodeURIComponent(links[0]![1]!);
    const prefix = 'vscode:mcp/install?';
    assert(uri.startsWith(prefix), `${file}: expected VS Code MCP install URL`);
    assert.deepEqual(JSON.parse(decodeURIComponent(uri.slice(prefix.length))), { name: NAME, ...http }, `${file}: VS Code install payload`);
  }

  // Scan tracked files and unignored additions. Build output, dependency trees,
  // and machine-local artifacts are outside the repository's install guidance.
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' });
  const install = /\b(?:npx|bunx|(?:npm|pnpm|yarn|bun)\s+(?:-[\w=-]+\s+)*(?:install|i|add|exec|dlx|x))\s+([^\r\n`;&|<>]*)/gi;
  const unrelated = /(?:^|[\s=])["']?wom(?=$|[@\s"')\]}]|\.(?:\s|$))/i;
  for (const file of new Set(files.split('\0').filter(Boolean))) {
    const path = join(root, file);
    if (!existsSync(path) || !lstatSync(path).isFile()) continue;
    const bytes = readFileSync(path);
    if (bytes.includes(0)) continue;
    const text = bytes.toString('utf8').replace(/\\\r?\n/g, ' ');
    assert(![...text.matchAll(install)].some(match => unrelated.test(match[1]!)),
      `${file}: installs the unrelated npm package. Use word-of-model.`);
  }
  console.log('PASS distribution manifests, VS Code links, and npm install guidance');
}

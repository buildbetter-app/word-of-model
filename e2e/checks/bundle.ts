import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { URLS } from '@wom/contract';
import { maybeObject } from '../support/canary.ts';
import { assertToolList, object, REQUEST_OPTIONS, stdio } from '../support/mcp.ts';
import { Sandbox } from '../support/process.ts';
import { FIXTURE_BUNDLE, REAL_BUNDLE, ROOT, Transcript } from '../support/transcript.ts';
import dependencyHosts from './allowed-hosts.json' with { type: 'json' };

const MAX_BYTES = 5_000_000;
const approvedHosts = new Set([...URLS.map((url) => new URL(url).hostname), 'json-schema.org', ...Object.keys(dependencyHosts)]);
const hostLiteral = /\bhttps?:\/\/(?:(?:[a-z0-9._~!$&()*+,;=:%-]+)@)?(\[[0-9a-f:.]+\]|[a-z0-9][a-z0-9.-]*)/gi;

type Metafile = { outputs: Record<string, { inputs: Record<string, { bytesInOutput: number }> }> };

export function checkBundleFiles(bundle: string, metafile: string, notices: string): { bytes: number; packages: string[] } {
  const bytes = Buffer.byteLength(bundle);
  assert(bytes > 0 && bytes <= MAX_BYTES, 'Real bundle exceeds 5 MB or is empty');
  for (const match of bundle.matchAll(hostLiteral)) assert(approvedHosts.has(match[1]!.toLowerCase()), 'Unapproved URL host in real bundle');
  const meta = JSON.parse(metafile) as Metafile;
  const outputs = Object.entries(meta.outputs).filter(([path]) => basename(path.replaceAll('\\', '/')) === 'wom.mjs');
  assert.equal(outputs.length, 1, 'Expected one wom.mjs output in dist/meta.json');
  const packages = new Set<string>();
  for (const [input, { bytesInOutput }] of Object.entries(outputs[0]![1].inputs)) {
    if (bytesInOutput <= 0) continue;
    const path = `/${input.replaceAll('\\', '/')}`;
    const marker = '/node_modules/';
    const index = path.lastIndexOf(marker);
    if (index === -1) continue;
    const match = /^(?:@[^/]+\/)?[^/]+/.exec(path.slice(index + marker.length));
    assert(match, 'Cannot read an inlined package name from dist/meta.json');
    packages.add(match[0]);
  }
  const runtimeNotices = notices.split(/^## /m).find(section => section.startsWith('Runtime JavaScript in the bundle\n'));
  assert(runtimeNotices, 'Missing runtime dependency notice section');
  const listed = Array.from(runtimeNotices.matchAll(/^### (\S+)$/gm), match => match[1]!).sort();
  const bundled = [...packages].sort();
  assert.deepEqual(listed, bundled, 'Runtime notices must name exactly the packages inlined in the bundle');
  return { bytes, packages: bundled };
}

if (import.meta.main) {
  const meta = join(ROOT, 'dist', 'meta.json');
  assert([REAL_BUNDLE, FIXTURE_BUNDLE, meta].every(existsSync), 'Bundle inputs missing: run pnpm build before pnpm check:bundle');
  const { bytes, packages } = checkBundleFiles(readFileSync(REAL_BUNDLE, 'utf8'), readFileSync(meta, 'utf8'),
    readFileSync(join(ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8'));
  const tmp = mkdtempSync(join(tmpdir(), 'wom-bundle-check-'));
  try {
    const transcript = new Transcript(join(tmp, 'trace'));
    const box = new Sandbox('E2', FIXTURE_BUNDLE, transcript);
    try {
      const client = await stdio(box);
      await client.listTools(undefined, REQUEST_OPTIONS);
      const listed = transcript.readSteps().find((step) =>
        step.surface === 'mcp_stdio' && maybeObject(step.request.message)?.method === 'tools/list');
      assert(listed?.surface === 'mcp_stdio');
      const result = object(listed.response.message).result;
      assertToolList(result);
      console.log(`Bundle checks passed: ${bytes} bytes, ${packages.length} dependency notices, tools/list ${Buffer.byteLength(JSON.stringify(result))} bytes`);
    } finally { await box.close(); }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

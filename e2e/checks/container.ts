// E15 is invoked by CI after it has built the image, never by pnpm e2e.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Health, Snapshot } from '@wom/contract';
import { httpValue } from '../support/data.ts';
import { http } from '../support/http.ts';
import { assertToolList, remote, REQUEST_OPTIONS } from '../support/mcp.ts';
import { elapsed, Sandbox, until } from '../support/process.ts';
import { REAL_BUNDLE, ROOT, Transcript } from '../support/transcript.ts';
import type { ScenarioResult } from '../support/transcript.ts';

const image = process.argv[2];
assert(image && /^[a-z0-9][a-z0-9_.:-]+$/.test(image), 'Pass the locally built image tag or ID');
const docker = (...args: string[]) => execFileSync('docker', args, { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
const containers: string[] = [];
function createContainer(...args: string[]): string {
  const id = docker('create', ...args, image!).trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  containers.push(id);
  return id;
}
const transcript = new Transcript();
const box = new Sandbox('E15', REAL_BUNDLE, transcript);
const snapshot = Snapshot.parse(JSON.parse(readFileSync(join(ROOT, 'catalog', 'snapshot.json'), 'utf8')));
let result: ScenarioResult = 'failed';
let running: string | undefined;
try {
  const start = performance.now();
  const missing = createContainer('--read-only', '-e', 'WOM_TRUSTED_PROXY_HOPS=0');
  const stopped = spawnSync('docker', ['start', '--attach', missing], {
    cwd: ROOT, encoding: 'utf8', timeout: 15_000,
  });
  if (stopped.error) throw stopped.error;
  const failure = { stdout: stopped.stdout, stderr: stopped.stderr, exit_code: stopped.status, signal: stopped.signal };
  transcript.record({ scenario: 'E15', surface: 'cli', request: { argv: ['serve'] }, response: failure,
    exit_code: failure.exit_code, ms: elapsed(start) });
  assert.equal(failure.exit_code, 2);
  assert.equal(failure.stdout, '');
  assert.deepEqual(JSON.parse(failure.stderr), { event: 'config_error', variable: 'WOM_PUBLIC_ORIGIN' });

  const port = '18879';
  const id = createContainer('--read-only', '--mount', 'type=volume,destination=/data',
    '--publish', `127.0.0.1::${port}`, '-e', `WOM_PORT=${port}`,
    '-e', 'WOM_PUBLIC_ORIGIN=https://service.example', '-e', 'WOM_TRUSTED_PROXY_HOPS=0');
  docker('start', id);
  running = id;
  assert.equal(docker('inspect', '--format', '{{.Config.User}} {{.HostConfig.ReadonlyRootfs}}', id).trim(), 'node true');
  assert.match(docker('exec', id, 'id', '-u').trim(), /^[1-9][0-9]*$/);
  assert.equal(docker('inspect', '--format', '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}}{{end}}{{end}}', id).trim(), 'volume');
  const bound = /^127\.0\.0\.1:([0-9]+)$/.exec(docker('port', id, `${port}/tcp`).trim());
  assert(bound?.[1], 'Docker must publish only on loopback');
  const origin = new URL(`http://127.0.0.1:${bound[1]}`);
  await until(() => {
    const log = docker('logs', id).split('\n')[0];
    return log?.startsWith('{"event":"listening",') ? true : undefined;
  }, 'Container did not start');
  assert.deepEqual(httpValue(await http(box, origin, '/healthz'), 200, Health), { ok: true });
  await until(() => docker('inspect', '--format', '{{.State.Health.Status}}', id).trim() === 'healthy' ? true : undefined,
    'Docker did not report healthy on the configured port', 25_000);
  const mcp = await remote(box, origin, { modern: true });
  assertToolList(await mcp.listTools(undefined, REQUEST_OPTIONS));
  await mcp.close();
  docker('exec', id, 'node', '/app/wom.mjs', 'admin', '--db', '/data/wom.sqlite', 'backup', '/data/e15.sqlite');
  docker('cp', `${id}:/data/e15.sqlite`, join(transcript.dir, 'db', 'wom.sqlite'));
  result = 'passed';
  console.log('E15 passed: non-root, read-only, data volume, Docker healthy on WOM_PORT, tools/list, and missing-origin exit 2');
} finally {
  try {
    if (running !== undefined) {
      const logs = spawnSync('docker', ['logs', running], { encoding: 'utf8', timeout: 5_000 });
      transcript.serviceLog(logs.stdout ?? '', logs.stderr ?? '');
    }
    await box.close();
  } finally {
    const removed = containers.map(id => spawnSync('docker', ['rm', '--force', '--volumes', id], { timeout: 30_000 }).status);
    if (removed.some(status => status !== 0)) result = 'failed';
    transcript.finish({ E15: result }, snapshot.catalog_version);
    console.log(`Artifact: e2e/artifacts/${basename(transcript.dir)}/`);
    assert(removed.every(status => status === 0), 'Could not remove the E15 containers by ID');
  }
}

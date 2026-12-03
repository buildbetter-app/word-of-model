import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, REAL_BUNDLE } from '../support/transcript.ts';

const scratch = mkdtempSync(join(tmpdir(), 'wom-shipping-'));
function command(cwd: string, program: string, ...args: string[]) {
  const result = spawnSync(program, args, { cwd, encoding: 'utf8', timeout: 20_000 });
  if (result.error !== undefined) throw result.error;
  return result;
}

try {
  const release = join(scratch, 'release');
  mkdirSync(join(release, 'dist'), { recursive: true });
  copyFileSync(REAL_BUNDLE, join(release, 'dist', 'wom.mjs'));
  for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) copyFileSync(join(ROOT, name), join(release, name));
  const version = command(release, process.execPath, 'dist/wom.mjs', '--version');
  assert.equal(version.status, 0);
  assert.match(version.stdout, /^\d+\.\d+\.\d+\n$/);
  const tag = `v${version.stdout.trim()}`;
  const packageScript = join(ROOT, 'e2e', 'checks', 'release-assets.sh');
  const out = join(release, '.cache', 'wom', 'release-assets');
  const mismatch = command(release, 'bash', packageScript, `${tag}0`);
  assert.equal(mismatch.status, 1);
  assert.equal(mismatch.stderr, 'Release tag must match the built version.\n');
  assert.deepEqual(readdirSync(out), []);
  assert.equal(command(release, 'bash', packageScript, tag).status, 0);
  const tarball = `word-of-model-${version.stdout.trim()}.tgz`;
  assert.deepEqual(readdirSync(out).sort(), ['SHA256SUMS', tarball].sort());
  const hash = createHash('sha256').update(readFileSync(join(out, tarball))).digest('hex');
  assert.equal(readFileSync(join(out, 'SHA256SUMS'), 'utf8'), `${hash}  ${tarball}\n`);
  for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
    const packed = command(out, 'tar', '-xOf', tarball, `package/${name}`);
    assert.equal(packed.status, 0);
    assert.equal(packed.stdout, readFileSync(join(ROOT, name), 'utf8'));
  }
  const installed = join(scratch, 'installed');
  mkdirSync(installed);
  const install = command(installed, 'npm', 'install', '--offline', '--no-fund', '--no-audit', '--ignore-scripts',
    '--cache', join(scratch, 'npm-cache'), join(out, tarball));
  assert.equal(install.status, 0, install.stderr);
  const bin = command(installed, join(installed, 'node_modules', '.bin', 'wom'), '--version');
  assert.equal(bin.status, 0);
  assert.equal(bin.stdout, version.stdout);
  console.log('PASS release tag binding, exact asset set, packaged notices, checksum and installed bin');

  const candidate = join(scratch, 'artifact');
  const checkout = join(scratch, 'checkout');
  const source = join(ROOT, 'catalog', 'snapshot.json');
  const dest = join(checkout, 'catalog', 'snapshot.json');
  mkdirSync(candidate);
  mkdirSync(join(checkout, 'catalog'), { recursive: true });
  writeFileSync(dest, 'original');
  const artifact = join(candidate, 'snapshot.json');
  const body = join(scratch, 'body.md');
  const validate = () => command(checkout, process.execPath, join(ROOT, 'e2e', 'checks', 'refresh-artifact.ts'), candidate, body);
  const rejected = () => {
    const result = validate();
    assert.equal(result.status, 1);
    assert.equal(result.stderr, 'Invalid catalog refresh artifact.\n');
    assert.equal(readFileSync(dest, 'utf8'), 'original');
  };
  symlinkSync(source, artifact);
  rejected();
  rmSync(artifact);
  mkdirSync(artifact);
  rejected();
  rmSync(artifact, { recursive: true });
  copyFileSync(source, artifact);
  const extra = join(candidate, 'unexpected.json');
  writeFileSync(extra, '{}');
  rejected();
  rmSync(extra);
  writeFileSync(artifact, Buffer.alloc(4 * 1024 * 1024 + 1));
  rejected();
  writeFileSync(artifact, '{"catalog_version":"synthetic-marker"}');
  rejected();
  // A schema alone accepts a duplicate key if its final value is valid.
  const committed = readFileSync(source, 'utf8');
  writeFileSync(artifact, '{"catalog_version":"synthetic-marker",' + committed.slice(1));
  rejected();
  const expectBranch = (snapshot: string): string => {
    writeFileSync(artifact, snapshot);
    const result = validate();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(dest, 'utf8'), snapshot);
    const digest = createHash('sha256').update(snapshot).digest('hex');
    assert.equal(result.stdout, `bot/catalog-refresh-${digest.slice(0, 12)}\n`);
    assert(readFileSync(body, 'utf8').includes(digest));
    return result.stdout;
  };
  const original = expectBranch(committed);
  const alternate = JSON.parse(committed);
  alternate.sources[0].revision = '0'.repeat(64);
  assert.notEqual(expectBranch(JSON.stringify(alternate, null, 2) + '\n'), original);
  console.log('PASS trusted refresh handoff rejects unsafe artifacts and names distinct branches by snapshot digest');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Snapshot } from '@wom/contract';

const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;

function snapshotBytes(directory: string): Buffer {
  if (!lstatSync(directory).isDirectory()) throw new Error();
  const entries = readdirSync(directory);
  if (entries.length !== 1 || entries[0] !== 'snapshot.json') throw new Error();
  const fd = openSync(join(directory, 'snapshot.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_SNAPSHOT_BYTES) throw new Error();
    const buffer = Buffer.alloc(MAX_SNAPSHOT_BYTES + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = readSync(fd, buffer, size, buffer.length - size, null);
      if (count === 0) break;
      size += count;
    }
    if (size !== stat.size) throw new Error();
    return buffer.subarray(0, size);
  } finally {
    closeSync(fd);
  }
}

try {
  const [, , directory, body] = process.argv;
  if (process.argv.length !== 4 || directory === undefined || body === undefined) throw new Error();
  const bytes = snapshotBytes(directory);
  const snapshot = Snapshot.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  if (!bytes.equals(Buffer.from(`${JSON.stringify(snapshot, null, 2)}\n`))) throw new Error();
  writeFileSync('catalog/snapshot.json', bytes);
  // Author the public PR text from a small set of schema-checked fields.
  const digest = createHash('sha256').update(bytes).digest('hex');
  const sources = snapshot.sources.map(source =>
    `- \`${source.id}\` at \`${source.revision}\`: ${source.records_used} used, ${source.records_skipped} skipped.`);
  writeFileSync(body, [
    '# Catalog refresh', '', `Catalog version: \`${snapshot.catalog_version}\`.`, '',
    `Snapshot SHA-256: \`${digest}\`.`, '', ...sources, '',
    'Run `pnpm catalog:propose` locally to write the candidate identifiers to `.cache/wom/proposals.json`.', '',
  ].join('\n'));
  console.log(`bot/catalog-refresh-${digest.slice(0, 12)}`);
} catch {
  process.stderr.write('Invalid catalog refresh artifact.\n');
  process.exitCode = 1;
}

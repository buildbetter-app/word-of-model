import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import type { Plugin } from 'esbuild';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const fixture: Plugin = {
  name: 'fixture-snapshot',
  setup(api) {
    api.onResolve({ filter: /\/catalog\/snapshot\.json$/ }, ({ path, resolveDir }) => {
      if (resolve(resolveDir, path) !== resolve(root, 'catalog/snapshot.json')) return;
      return { path: resolve(root, 'packages/contract/src/fixtures/snapshot.fixture.json') };
    });
  },
};

async function bundle(outfile: string, plugins: Plugin[]) {
  return build({
    absWorkingDir: root,
    entryPoints: ['packages/cli/src/index.ts'],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    metafile: true,
    plugins,
    // CommonJS dependencies can require Node built-ins inside the ESM bundle.
    banner: { js: "#!/usr/bin/env node\nimport { createRequire as womCreateRequire } from 'node:module';\nconst require = womCreateRequire(import.meta.url);" },
  });
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--fixture-only')) {
  process.stderr.write('{"error":"invalid_request"}\n');
  process.exitCode = 2;
} else {
  if (args.length === 0) {
    const { metafile } = await bundle('dist/wom.mjs', []);
    await writeFile(resolve(root, 'dist/meta.json'), `${JSON.stringify(metafile, null, 2)}\n`);
    process.stdout.write('Built dist/wom.mjs and dist/meta.json\n');
  }
  await bundle('dist/wom-fixture.mjs', [fixture]);
  process.stdout.write('Built dist/wom-fixture.mjs\n');
}

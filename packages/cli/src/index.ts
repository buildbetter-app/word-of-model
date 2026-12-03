import { createCatalog, parseSnapshot } from '@wom/catalog';
import type { Catalog } from '@wom/catalog';
import { CatalogVersion, parseOutput, Version } from '@wom/contract';

import manifest from '../../../package.json' with { type: 'json' };
import bundledSnapshot from '../../../catalog/snapshot.json' with { type: 'json' };
import { runCli } from './program.ts';

export { ClientBackend } from './client-backend.ts';

if (import.meta.main) {
  try {
    const version = parseOutput(Version, manifest.version);
    const catalogVersion = parseOutput(CatalogVersion, bundledSnapshot.catalog_version);
    let catalog: Catalog | undefined;
    process.exitCode = await runCli(process.argv.slice(2), {
      version, catalogVersion, catalog: () => catalog ??= createCatalog(parseSnapshot(bundledSnapshot)),
    });
  } catch {
    process.stderr.write('{"error":"internal"}\n');
    process.exitCode = 1;
  }
}

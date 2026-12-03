import { readFileSync } from 'node:fs';

import { createCatalog, parseSnapshot } from '@wom/catalog';
import type { Catalog } from '@wom/catalog';
import { WomError } from '@wom/contract';
import type { Version } from '@wom/contract';
import { createMcpFetch } from '@wom/mcp';
import { createApp, createService, listen, loadServiceConfig, openStore } from '@wom/service';

const SERVICE_VARIABLES: ReadonlySet<string> = new Set([
  'WOM_HOST', 'WOM_PORT', 'WOM_DB', 'WOM_SNAPSHOT_PATH', 'WOM_PUBLIC_ORIGIN',
  'WOM_TRUSTED_PROXY_HOPS', 'WOM_ALLOWED_ORIGINS', 'WOM_REGISTRATION', 'WOM_MIN_GROUPS',
  'WOM_ANON_DAILY_REVIEW_CAP', 'WOM_REVIEWS_CACHE_TTL_S',
]);

export class ServeConfigError extends Error {
  readonly variable: string;

  constructor(variable: unknown) {
    super('config_error');
    this.variable = typeof variable === 'string' && SERVICE_VARIABLES.has(variable) ? variable : 'unknown';
  }
}

export async function serve(
  flags: Parameters<typeof loadServiceConfig>[1],
  version: Version,
  bundledCatalog: () => Catalog,
): Promise<void> {
  let config: ReturnType<typeof loadServiceConfig>;
  try {
    config = loadServiceConfig(process.env, flags);
  } catch (error) {
    if (error instanceof WomError && error.code === 'invalid_request') {
      const variable = 'variable' in error && Object.hasOwn(error, 'variable') ? error.variable : undefined;
      throw new ServeConfigError(variable);
    }
    throw new WomError('internal');
  }

  let snapshot: ReturnType<typeof parseSnapshot> | undefined;
  if (config.snapshotPath !== undefined) {
    try {
      snapshot = parseSnapshot(JSON.parse(readFileSync(config.snapshotPath, 'utf8')) as unknown);
    } catch {
      throw new ServeConfigError('WOM_SNAPSHOT_PATH');
    }
  }

  try {
    const catalog = snapshot === undefined ? bundledCatalog() : createCatalog(snapshot);
    const store = openStore(config.dbPath);
    const service = createService({ catalog, store, config, version });
    const mcpFetch = createMcpFetch({ backendFor: service.backendFor, version });
    const app = createApp({ service, config, mcpFetch });
    // The listener owns HTTP address handling and the first stdout line.
    await listen({ app, config });
  } catch {
    throw new WomError('internal');
  }
}

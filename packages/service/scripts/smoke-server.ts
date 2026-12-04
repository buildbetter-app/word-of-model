// The smoke driver starts this child and talks to it over real loopback HTTP.
import { ErrorBody, WomError, parseOutput, toWomError } from '@wom/contract';
import { FIXTURE_SNAPSHOT } from '@wom/contract/fixtures';
import { createApp, createService, listen, loadServiceConfig, openStore } from '../src/index.ts';
import { fixtureCatalog } from './fixture-catalog.ts';

async function run(): Promise<void> {
  const [, , db, initialClock, snapshotMode] = process.argv;
  if (db === undefined || initialClock === undefined) throw new WomError('internal');
  let clock = new Date(initialClock).getTime();
  let elapsed = clock;
  let aggregationMs = 0;
  const config = loadServiceConfig(process.env, { host: '127.0.0.1', port: 0, db });
  const store = openStore(config.dbPath);
  try {
    const snapshot = structuredClone(FIXTURE_SNAPSHOT);
    if (snapshotMode === 'redirect') {
      snapshot.models = snapshot.models.filter(({ id }) => id !== 'alpha/one-2');
      snapshot.results = snapshot.results.filter(({ model }) => model !== 'alpha/one-2');
      snapshot.support = snapshot.support.filter(({ model }) => model !== 'alpha/one-2');
      snapshot.redirects.unshift({ from: 'alpha/one-2', to: 'alpha/one-1' });
    }
    const queryReviewTotals = store.queryReviewTotals;
    store.queryReviewTotals = (...args) => {
      // Advance only during the SQL call, which makes budget tests independent of runner speed.
      try { return queryReviewTotals(...args); } finally { elapsed += aggregationMs; }
    };
    const service = createService({ store, config, catalog: fixtureCatalog(snapshot), version: '0.1.0', now: () => new Date(clock), monotonic: () => elapsed });
    const listener = await listen({ config, app: createApp({ service, config, mcpFetch: null }) });
    let closing = false;
    const close = async () => {
      if (closing) return;
      closing = true;
      try { await listener.close(); } finally {
        store.close();
        if (process.connected) process.disconnect();
      }
    };
    process.on('message', (message: { close?: boolean; ms?: number; aggregationMs?: number }) => {
      if (message.close === true) void close().catch(fail);
      else if (typeof message.ms === 'number') {
        elapsed = Math.max(elapsed, message.ms);
        clock = message.ms;
        process.send?.({ clock });
      } else if (typeof message.aggregationMs === 'number') {
        aggregationMs = message.aggregationMs;
        process.send?.({ aggregationMs });
      }
    });
    process.once('disconnect', () => { void close().catch(fail); });
  } catch (error) {
    store.close();
    throw error;
  }
}

function fail(error: unknown): void {
  console.error(JSON.stringify(parseOutput(ErrorBody, toWomError(error).toBody())));
  process.exitCode = 1;
  if (process.connected) process.disconnect();
}

await run().catch(fail);

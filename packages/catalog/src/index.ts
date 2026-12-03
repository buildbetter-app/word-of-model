// Slice A replaces this foundation stub.

import { WomError } from '@wom/contract';
import type {
  BenchmarksInput,
  BenchmarksOutput,
  CatalogVersion,
  HarnessId,
  LookupInput,
  LookupOutput,
  ModelId,
  Snapshot,
} from '@wom/contract';

export function parseSnapshot(json: unknown): Snapshot {
  throw new WomError('internal');
}

export function createCatalog(snapshot: Snapshot): Catalog {
  throw new WomError('internal');
}

export interface Catalog {
  readonly version: CatalogVersion;
  readonly snapshot: Snapshot;
  lookup(input: LookupInput): LookupOutput;
  getBenchmarks(input: BenchmarksInput): BenchmarksOutput;
  resolveModel(idOrAlias: string): ModelId | null;
  resolveHarness(idOrAlias: string): HarnessId | null;
}

// Slice B replaces this foundation stub.

import type { Catalog } from '@wom/catalog';
import { WomError } from '@wom/contract';
import type { AuthState, Backend, Caller, GroupSlug, Identity, InviteCode, IsoDate, McpFetch, ReporterId } from '@wom/contract';

// Slice B completes ServiceConfig; these are the fields needed for composition.
export type ServiceConfig = { host: string; port: number; dbPath: string; snapshotPath?: string };

// Slice B completes Store; other slices pass it through without inspecting it.
export type Store = object;

export function loadServiceConfig(
  env: Record<string, string | undefined>,
  flags: { host?: string; port?: number; db?: string; snapshot?: string },
): ServiceConfig {
  throw new WomError('internal');
}

export function openStore(dbPath: string): Store {
  throw new WomError('internal');
}

export function createService(o: {
  catalog: Catalog;
  store: Store;
  config: ServiceConfig;
  version: string;
  now?: () => Date;
}): Service {
  throw new WomError('internal');
}

export interface Service {
  authenticate(authorizationHeader: string | undefined): { caller: Caller | null; auth: AuthState };
  backendFor(ctx: { caller: Caller | null; auth: AuthState }): Backend;
}

export function createApp(o: {
  service: Service;
  config: ServiceConfig;
  mcpFetch: McpFetch | null;
}): { fetch(request: Request, env?: unknown): Response | Promise<Response> } {
  throw new WomError('internal');
}

export async function listen(o: {
  app: { fetch(request: Request, env?: unknown): Response | Promise<Response> };
  config: ServiceConfig;
}): Promise<{ host: string; port: number; close(): Promise<void> }> {
  throw new WomError('internal');
}

export const admin: {
  createInvite(store: Store, group: GroupSlug, uses: number): { code: InviteCode };
  listInvites(store: Store): { group: GroupSlug; uses_left: number; created_on: IsoDate }[];
  listReporters(store: Store): {
    reporter_id: ReporterId;
    identity: Identity;
    group: GroupSlug | null;
    revoked: boolean;
    reviews: number;
    created_on: IsoDate;
  }[];
  revokeReporter(store: Store, id: ReporterId): void;
  setGroup(store: Store, id: ReporterId, group: GroupSlug | null): void;
  backup(store: Store, path: string): Promise<void>;
} = {
  createInvite(store, group, uses) {
    throw new WomError('internal');
  },
  listInvites(store) {
    throw new WomError('internal');
  },
  listReporters(store) {
    throw new WomError('internal');
  },
  revokeReporter(store, id) {
    throw new WomError('internal');
  },
  setGroup(store, id, group) {
    throw new WomError('internal');
  },
  async backup(store, path) {
    throw new WomError('internal');
  },
};

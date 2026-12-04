import { isIP } from 'node:net';
import {
  ANON_REVIEWS_PER_DAY_GLOBAL_DEFAULT,
  MIN_GROUPS_DEFAULT,
  MIN_GROUPS_MAX,
  MIN_GROUPS_MIN,
  REVIEWS_CACHE_TTL_S_DEFAULT,
  Registration,
  WomError,
} from '@wom/contract';
import { authorityHostname, isDnsName, isLoopbackListener } from './network.ts';

export type ServiceConfig = {
  host: string;
  port: number;
  dbPath: string;
  snapshotPath?: string;
  publicOrigin?: string;
  trustedProxyHops: number;
  allowedOrigins: readonly string[];
  registration: Registration;
  minGroups: number;
  anonDailyReviewCap: number;
  reviewsCacheTtlS: number;
};

const VARIABLES = [
  'WOM_HOST', 'WOM_PORT', 'WOM_DB', 'WOM_SNAPSHOT_PATH', 'WOM_PUBLIC_ORIGIN',
  'WOM_TRUSTED_PROXY_HOPS', 'WOM_ALLOWED_ORIGINS', 'WOM_REGISTRATION', 'WOM_MIN_GROUPS',
  'WOM_ANON_DAILY_REVIEW_CAP', 'WOM_REVIEWS_CACHE_TTL_S',
] as const;
type Variable = (typeof VARIABLES)[number];
const recognized = new Set<string>(VARIABLES);

function bad(variable: Variable | 'unknown'): never {
  throw Object.assign(new WomError('invalid_request'), { variable });
}

function integer(value: string | number, low: number, high: number, variable: Variable): number {
  if (typeof value === 'string' && !/^\d+$/.test(value)) bad(variable);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < low || n > high) bad(variable);
  return n;
}

function filePath(value: string, variable: Variable): string {
  if (!value.trim() || /[\x00-\x1f\x7f]/.test(value)) bad(variable);
  return value;
}

export function databasePath(value: string): string {
  if (value === ':memory:' || /^file:|^[a-z][a-z\d+.-]*:\/\//i.test(value)) bad('WOM_DB');
  return filePath(value, 'WOM_DB');
}

function listenHost(value: string): string {
  const host = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
  if (isIP(host) === 6) {
    const normalized = authorityHostname(`[${host}]`);
    if (normalized === null) bad('WOM_HOST');
    return normalized.slice(1, -1);
  }
  if (value !== host || !isDnsName(host)) bad('WOM_HOST');
  return host.toLowerCase();
}

function origin(value: string, variable: Variable): string {
  const authority = /^https?:\/\/([^/?#]+)\/?$/.exec(value)?.[1];
  if (authorityHostname(authority) === null) bad(variable);
  return new URL(value).origin;
}

export function loadServiceConfig(
  env: Record<string, string | undefined>,
  flags: { host?: string; port?: number; db?: string; snapshot?: string },
): ServiceConfig {
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && name.startsWith('WOM_') && name !== 'WOM_URL' && !recognized.has(name)) bad('unknown');
  }
  const host = listenHost(flags.host ?? env.WOM_HOST ?? '127.0.0.1');
  const port = integer(flags.port ?? env.WOM_PORT ?? 8787, 0, 65_535, 'WOM_PORT');
  const dbPath = databasePath(flags.db ?? env.WOM_DB ?? './wom.sqlite');
  const snapshot = flags.snapshot ?? env.WOM_SNAPSHOT_PATH;
  const snapshotPath = snapshot === undefined ? undefined : filePath(snapshot, 'WOM_SNAPSHOT_PATH');
  const loopback = isLoopbackListener(host);

  if (!loopback && env.WOM_PUBLIC_ORIGIN === undefined) bad('WOM_PUBLIC_ORIGIN');
  if (!loopback && env.WOM_TRUSTED_PROXY_HOPS === undefined) bad('WOM_TRUSTED_PROXY_HOPS');
  const publicOrigin = env.WOM_PUBLIC_ORIGIN === undefined ? undefined : origin(env.WOM_PUBLIC_ORIGIN, 'WOM_PUBLIC_ORIGIN');
  const trustedProxyHops = integer(env.WOM_TRUSTED_PROXY_HOPS ?? 0, 0, 5, 'WOM_TRUSTED_PROXY_HOPS');
  const origins = env.WOM_ALLOWED_ORIGINS ?? '';
  const allowedOrigins = origins === '' ? [] : origins.split(',').map((value) => origin(value.trim(), 'WOM_ALLOWED_ORIGINS'));
  const registration = Registration.safeParse(env.WOM_REGISTRATION ?? 'open');
  if (!registration.success) bad('WOM_REGISTRATION');

  return {
    host, port, dbPath, snapshotPath, publicOrigin, trustedProxyHops, allowedOrigins, registration: registration.data,
    minGroups: integer(env.WOM_MIN_GROUPS ?? MIN_GROUPS_DEFAULT, MIN_GROUPS_MIN, MIN_GROUPS_MAX, 'WOM_MIN_GROUPS'),
    anonDailyReviewCap: integer(env.WOM_ANON_DAILY_REVIEW_CAP ?? ANON_REVIEWS_PER_DAY_GLOBAL_DEFAULT, 0, 1_000_000, 'WOM_ANON_DAILY_REVIEW_CAP'),
    reviewsCacheTtlS: integer(env.WOM_REVIEWS_CACHE_TTL_S ?? REVIEWS_CACHE_TTL_S_DEFAULT, 0, 3600, 'WOM_REVIEWS_CACHE_TTL_S'),
  };
}

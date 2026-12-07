import { z } from 'zod';
import { SERVICE_CONFIG_VARIABLES, SERVE_EVENTS, URL_SOURCES } from './agent-strings.ts';
import { Count } from './catalog.ts';
import { Contract, identityMatchesKind, TokenRotated } from './review.ts';
import {
  CatalogVersion, GroupSlug, InviteCode, IsoDate, ListenAddress, ReporterId, ReporterToken, ServiceUrl, Version,
} from './grammar.ts';
import { StatusOutput } from './ops.ts';
import { Identity, ReporterKind } from './vocab.ts';

export const ClientConfig = z.strictObject({ url: ServiceUrl.optional() });
export const ClientCredential = z.strictObject({ token: ReporterToken, reporter_id: ReporterId });
export type ClientCredential = z.infer<typeof ClientCredential>;
export const CliDone = z.strictObject({ contract: Contract });
export const UrlSource = z.enum(URL_SOURCES);
export type UrlSource = z.infer<typeof UrlSource>;

export const CliConfigView = z.strictObject({
  contract: Contract,
  url: ServiceUrl.nullable(),
  url_source: UrlSource,
}).refine(({ url, url_source }) => (url !== null) === (url_source === 'config'));

export const CliStatus = z.strictObject({
  contract: Contract,
  version: Version,
  catalog_version: CatalogVersion,
  url_configured: z.boolean(),
  service_origin: ServiceUrl.nullable(),
  url_source: UrlSource,
  token_stored: z.boolean(),
  service: StatusOutput.nullable(),
}).refine(({ service_origin, url_source, url_configured, service, token_stored }) =>
  (service_origin !== null) === (url_source === 'config') &&
  url_configured === (url_source !== 'none') &&
  url_configured === (service !== null) && (url_configured || !token_stored));

export const InviteUses = z.int().min(1).max(1000);
export const InviteCreated = z.strictObject({ invite_code: InviteCode, group: GroupSlug, uses: InviteUses });
export const InviteList = z.array(z.strictObject({
  group: GroupSlug,
  uses_left: z.int().min(0).max(1000),
  created_on: IsoDate,
}));
export const ReporterList = z.array(z.strictObject({
  reporter_id: ReporterId, identity: Identity, group: GroupSlug.nullable(), revoked: z.boolean(), reviews: Count, created_on: IsoDate,
}));

export const CliRegistered = z.strictObject({
  contract: Contract, reporter_id: ReporterId, identity: Identity, reporter_kind: ReporterKind,
}).refine(identityMatchesKind, { path: ['reporter_kind'] });
export const CliTokenRotated = TokenRotated.omit({ token: true });
export const ServeConfigFailure = z.strictObject({
  event: z.literal(SERVE_EVENTS.configError),
  variable: z.enum(SERVICE_CONFIG_VARIABLES),
});
export const ServeListening = z.strictObject({
  event: z.literal(SERVE_EVENTS.listening),
  host: ListenAddress,
  port: z.int().min(1).max(65_535),
});

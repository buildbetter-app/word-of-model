import type { z } from 'zod';

import { Count, Snapshot } from './catalog.ts';
import { CliConfigView, CliDone, CliRegistered, CliStatus, CliTokenRotated, InviteCreated, InviteList, ReporterList, ServeConfigFailure, ServeListening } from './cli.ts';
import { ErrorBody, WomError } from './errors.ts';
import { CatalogVersion, GroupSlug, IsoDate, ReporterId, Version } from './grammar.ts';
import { Health, OPERATION_SCHEMAS, StatusOutput, VocabOutput } from './ops.ts';
import { RefreshCandidateSummary, RefreshPublicReport } from './refresh.ts';
import { Registered, ReporterDeleted, ReviewDeleted, ReporterView, TokenRotated } from './review.ts';
import { Identity } from './vocab.ts';

export type ZodType<T = unknown> = z.ZodType<T>;

// The build check walks these same objects. Keep operator-only schemas scoped
// separately so their grammars cannot reach public or agent-facing responses.
export const OUTPUT_SCHEMAS = Object.freeze({
  operations: OPERATION_SCHEMAS,
  service: Object.freeze({ Health, StatusOutput, VocabOutput, Snapshot, ErrorBody, Registered, ReporterDeleted, ReviewDeleted, ReporterView, TokenRotated }),
  cli: Object.freeze({ CliConfigView, CliDone, CliRegistered, CliStatus, CliTokenRotated, ServeConfigFailure, ServeListening }),
  admin: Object.freeze({ InviteCreated, InviteList, ReporterList }),
  publication: Object.freeze({ Snapshot, RefreshCandidateSummary, RefreshPublicReport }),
  values: Object.freeze({ Count, CatalogVersion, GroupSlug, Identity, IsoDate, ReporterId, Version }),
});

const registered = new Set<ZodType>([
  ...Object.values(OUTPUT_SCHEMAS.operations).map(({ output }) => output),
  ...Object.values(OUTPUT_SCHEMAS.service),
  ...Object.values(OUTPUT_SCHEMAS.cli),
  ...Object.values(OUTPUT_SCHEMAS.admin),
  ...Object.values(OUTPUT_SCHEMAS.publication),
  ...Object.values(OUTPUT_SCHEMAS.values),
]);

/** Egress accepts only the exact registered contract schema objects. */
export function parseOutput<S extends ZodType>(schema: S, value: unknown): z.output<S> {
  if (!registered.has(schema)) throw new WomError('internal');
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new WomError('internal');
}

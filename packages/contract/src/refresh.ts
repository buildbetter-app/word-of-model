import { z } from 'zod';
import { PROPOSAL_FLAGS, REFRESH_ACKNOWLEDGEMENT_FIELDS, REFRESH_REASONS } from './agent-strings.ts';
import { Count } from './catalog.ts';
import { CatalogVersion, ModelId, RefreshHashPrefix, Revision } from './grammar.ts';
import { SourceId } from './vocab.ts';

export const REFRESH_CANDIDATE_SUMMARY_MAX_BYTES = 128 * 1024;
const MAX_CANDIDATES = 512;
export const ProposalFlag = z.enum(PROPOSAL_FLAGS);
export type ProposalFlag = z.infer<typeof ProposalFlag>;

const candidateFields = {
  new_candidates: z.int().min(0).max(MAX_CANDIDATES),
  candidates: z.array(z.strictObject({
    length: z.int().min(3).max(65),
    sha256_prefix: RefreshHashPrefix,
    flags: z.array(ProposalFlag).max(3).refine(flags => new Set(flags).size === flags.length),
  })).max(MAX_CANDIDATES),
};

const countMatches = (summary: { new_candidates: number; candidates: readonly unknown[] }) =>
  summary.new_candidates === summary.candidates.length;

export const RefreshCandidateSummary = z.strictObject(candidateFields).refine(countMatches);

const RefreshReason = z.enum(REFRESH_REASONS);
const ReasonCounts = z.partialRecord(RefreshReason, Count);

export const RefreshPublicReport = z.strictObject({
  changed: z.boolean(),
  catalog_version: CatalogVersion,
  ...candidateFields,
  sources: z.array(z.strictObject({
    id: SourceId, revision: Revision, records_used: Count, records_skipped: Count,
    skipped_by_reason: ReasonCounts, warnings_by_reason: ReasonCounts,
  })),
  models_changed: z.array(ModelId),
  needs_acknowledgement: z.array(z.strictObject({
    id: ModelId, fields: z.array(z.enum(REFRESH_ACKNOWLEDGEMENT_FIELDS)),
  })),
  models_with_unknown_status: z.array(ModelId),
  rejected: z.array(z.strictObject({
    source: SourceId, reason: RefreshReason, length: Count, sha256_prefix: RefreshHashPrefix,
  })),
}).refine(countMatches);

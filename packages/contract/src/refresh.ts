import { z } from 'zod';
import { RefreshHashPrefix } from './grammar.ts';

export const REFRESH_CANDIDATE_SUMMARY_MAX_BYTES = 128 * 1024;
const MAX_CANDIDATES = 512;
export const ProposalFlag = z.enum(['no_digit', 'deprecated', 'single_segment']);
export type ProposalFlag = z.infer<typeof ProposalFlag>;

export const RefreshCandidateSummary = z.strictObject({
  new_candidates: z.int().min(0).max(MAX_CANDIDATES),
  candidates: z.array(z.strictObject({
    length: z.int().min(3).max(65),
    sha256_prefix: RefreshHashPrefix,
    flags: z.array(ProposalFlag).max(3).refine(flags => new Set(flags).size === flags.length),
  })).max(MAX_CANDIDATES),
}).refine(summary => summary.new_candidates === summary.candidates.length);

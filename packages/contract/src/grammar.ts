// Identifier grammars (docs/spec.md section 3.1).
//
// Every exported string grammar has a bounded length and an anchored pattern,
// or a closed list of values. The contract checker walks schemas that use them.

import { z } from 'zod';
import { REVIEW_FIELD_MEANINGS } from './agent-strings.ts';

import { lintModelSlug, MODEL_SLUG_MAX_LENGTH, MODEL_SLUG_PATTERN } from './idlint.ts';
import { URLS } from './urls.ts';
import { REASONING_MAX_LENGTH, REASONING_MIN_LENGTH } from './limits.ts';

// ---------------------------------------------------------------------------
// Catalog identifiers
// ---------------------------------------------------------------------------

const LAB_ID_MAX_LENGTH = 24;
const MODEL_ID_MAX_LENGTH = LAB_ID_MAX_LENGTH + 1 + MODEL_SLUG_MAX_LENGTH;

/** A lab: `anthropic`. */
export const LabId = z
  .string()
  .max(LAB_ID_MAX_LENGTH)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
export type LabId = z.infer<typeof LabId>;

/** The part of a model id after the slash: `claude-opus-4-8`. Also passes the structural rules of section 3.2. */
export const ModelSlug = z
  .string()
  .max(MODEL_SLUG_MAX_LENGTH)
  .regex(MODEL_SLUG_PATTERN)
  .refine((slug) => lintModelSlug(slug).ok);
export type ModelSlug = z.infer<typeof ModelSlug>;

/**
 * Splits `<LabId>/<ModelSlug>` at its one slash. Returns null when the string
 * does not have exactly one slash with text on both sides. It does not validate
 * either part.
 */
export function splitModelId(id: string): { lab: string; slug: string } | null {
  const slash = id.indexOf('/');
  if (slash <= 0 || slash === id.length - 1 || id.indexOf('/', slash + 1) !== -1) return null;
  return { lab: id.slice(0, slash), slug: id.slice(slash + 1) };
}

/** A model: `openai/gpt-6.2-sol`. The lab part is a LabId and the slug part a ModelSlug. */
export const ModelId = z
  .string()
  .max(MODEL_ID_MAX_LENGTH)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*\/[a-z0-9]+([._-][a-z0-9]+)*$/)
  .refine((id) => {
    const parts = splitModelId(id);
    return parts !== null && parts.lab.length <= LAB_ID_MAX_LENGTH && lintModelSlug(parts.slug).ok;
  });
export type ModelId = z.infer<typeof ModelId>;

/** A harness: `claude-code`. At most 4 hyphen-separated segments. */
export const HarnessId = z
  .string()
  .max(32)
  .regex(/^[a-z0-9]+(-[a-z0-9]+){0,3}$/);
export type HarnessId = z.infer<typeof HarnessId>;

/** A benchmark: `terminal-bench`. Same grammar as HarnessId. */
export const BenchmarkId = z
  .string()
  .max(32)
  .regex(/^[a-z0-9]+(-[a-z0-9]+){0,3}$/);
export type BenchmarkId = z.infer<typeof BenchmarkId>;

// ---------------------------------------------------------------------------
// Versions, dates and revisions
// ---------------------------------------------------------------------------

/** 1 to 4 dotted components of 1 to 5 digits: `2.1.321`. */
export const Version = z
  .string()
  .max(23)
  .regex(/^\d{1,5}(\.\d{1,5}){0,3}$/);
export type Version = z.infer<typeof Version>;

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function isCalendarDate(year: number, month: number, day: number): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

/** A real calendar day, year 2000 to 2100: `2026-12-03`. */
export const IsoDate = z
  .string()
  .max(10)
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((date) => {
    const year = Number(date.slice(0, 4));
    return year >= 2000 && year <= 2100 && isCalendarDate(year, Number(date.slice(5, 7)), Number(date.slice(8, 10)));
  });
export type IsoDate = z.infer<typeof IsoDate>;

/** A year, a year and month, or a full date, valid where present: `2026-01`. */
export const PartialDate = z
  .string()
  .max(10)
  .regex(/^\d{4}(-\d{2}(-\d{2})?)?$/)
  .refine((date) => {
    if (date.length === 4) return true;
    const year = Number(date.slice(0, 4));
    const month = Number(date.slice(5, 7));
    if (date.length === 7) return month >= 1 && month <= 12;
    return isCalendarDate(year, month, Number(date.slice(8, 10)));
  });
export type PartialDate = z.infer<typeof PartialDate>;

/** `2026-11`. */
export const Month = z
  .string()
  .max(7)
  .regex(/^\d{4}-\d{2}$/);
export type Month = z.infer<typeof Month>;

/** The UTC build day, then a counter from 1 to 999: `2026-12-03.1`. */
export const CatalogVersion = z
  .string()
  .max(14)
  .regex(/^\d{4}-\d{2}-\d{2}\.\d{1,3}$/)
  .refine((version) => {
    const counter = Number(version.slice(11));
    return counter >= 1 && counter <= 999 &&
      isCalendarDate(Number(version.slice(0, 4)), Number(version.slice(5, 7)), Number(version.slice(8, 10)));
  });
export type CatalogVersion = z.infer<typeof CatalogVersion>;

/** A git commit (40 hex) or a SHA-256 of fetched bytes (64 hex). */
export const Revision = z
  .string()
  .max(64)
  .regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/);
export type Revision = z.infer<typeof Revision>;

// ---------------------------------------------------------------------------
// Server-minted and operator-minted values
// ---------------------------------------------------------------------------

/** Server-minted: `rep_` and 16 random bytes in lowercase hexadecimal. */
export const ReporterId = z
  .string()
  .max(36)
  .regex(/^rep_[0-9a-f]{32}$/);
export type ReporterId = z.infer<typeof ReporterId>;

/** Server-minted: `rev_` and 16 random bytes in lowercase hexadecimal. */
export const ReviewId = z
  .string()
  .max(36)
  .regex(/^rev_[0-9a-f]{32}$/);
export type ReviewId = z.infer<typeof ReviewId>;

/** Server-minted: `wom_` and 32 random bytes in lowercase hexadecimal. */
export const ReporterToken = z
  .string()
  .max(68)
  .regex(/^wom_[0-9a-f]{64}$/);
export type ReporterToken = z.infer<typeof ReporterToken>;

/** Operator-minted: `inv_` and 16 random bytes in base64url. Input-only. */
export const InviteCode = z
  .string()
  .max(26)
  .regex(/^inv_[A-Za-z0-9_-]{22}$/);
export type InviteCode = z.infer<typeof InviteCode>;

/** An operator-assigned group: `acme`. Input-only. */
export const GroupSlug = z
  .string()
  .max(32)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
export type GroupSlug = z.infer<typeof GroupSlug>;

/** Client-minted. Input-only. */
export const IdempotencyKey = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9_-]{22,64}$/);
export type IdempotencyKey = z.infer<typeof IdempotencyKey>;

// ---------------------------------------------------------------------------
// Other inputs
// ---------------------------------------------------------------------------

/** A loose name for `lookup`: `gpt 6.2 sol`. Input-only; it is never returned. */
export const LookupQuery = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9 ._:/@+-]{1,64}$/);
export type LookupQuery = z.infer<typeof LookupQuery>;

const LOOPBACK_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]'];

/**
 * The URL rule of section 6.2: scheme `https`, or `http` when the host is
 * `localhost`, `127.0.0.1` or `[::1]`; no userinfo, query or fragment; path
 * empty or `/`.
 */
function isServiceUrl(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  const schemeAllowed = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.includes(url.hostname));
  return (
    schemeAllowed &&
    url.hostname !== '' &&
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === '' &&
    url.pathname === '/'
  );
}

/**
 * The origin of a service: `https://wom.example.org`. The pattern
 * admits a scheme, a host, an optional port and an optional trailing slash, and
 * nothing else; the refinement applies the URL rule of section 6.2.
 */
export const ServiceUrl = z
  .string()
  .max(200)
  .regex(/^https?:\/\/[A-Za-z0-9.:[\]-]+\/?$/)
  .refine(isServiceUrl);
export type ServiceUrl = z.infer<typeof ServiceUrl>;

/** A lookup key for an upstream benchmark row. Lives only in registry files and is never served. */
export const UpstreamKey = z
  .string()
  .max(96)
  .regex(/^[A-Za-z0-9._:/@+-]{1,96}$/);
export type UpstreamKey = z.infer<typeof UpstreamKey>;

/** A models.dev provider key. Lives only in registry files and is never served. */
export const ProviderKey = z
  .string()
  .max(48)
  .regex(/^[a-z0-9][a-z0-9.-]{0,47}$/);
export type ProviderKey = z.infer<typeof ProviderKey>;

/** One of the complete strings of the closed URL list (section 3.4). */
export const Url = z.enum(URLS);
export type Url = z.infer<typeof Url>;
/** Media type accepted on JSON POST bodies by both service ingress gates. */
export function isJsonRequestType(value: string | null | undefined): boolean {
  return typeof value === 'string' && /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(value);
}

/** A clipped SHA-256 digest used in the public refresh candidate summary. */
export const RefreshHashPrefix = z.string().max(12).regex(/^[0-9a-f]{12}$/);

/** Numeric address reported by Node's bound TCP listener. */
export const ListenAddress = z.string().max(45).regex(/^[0-9a-fA-F:.]{2,45}$/).refine(value => {
  try {
    const bracketed = value.includes(':') ? `[${value}]` : value;
    return new URL(`http://${bracketed}`).hostname === bracketed || value.includes(':');
  } catch { return false; }
});

// These named input grammars carry descriptions for the advertised MCP schema.
export const ReviewModelId = ModelId.describe(REVIEW_FIELD_MEANINGS.model_id);
export const ReviewHarnessId = HarnessId.describe(REVIEW_FIELD_MEANINGS.harness_id);

/** NFKC followed by the punctuation and whitespace rules of S10. */
function normalizeReviewReasoning(text: string): string {
  return text.normalize('NFKC')
    .replace(/[‘’‚‛‹›]/g, "'")
    .replace(/[“”„‟«»]/g, '"')
    .replace(/\p{Dash}/gu, '-')
    .replace(/…/g, '...')
    .replace(/[\s\p{White_Space}]+/gu, ' ')
    .trim();
}

const reasoningAlphabet = /^[A-Za-z0-9 .,;:!?'"()\-/%+&=]+$/;

function isReviewReasoning(text: string): boolean {
  if (text.length < REASONING_MIN_LENGTH || text.length > REASONING_MAX_LENGTH ||
      !reasoningAlphabet.test(text) || text !== normalizeReviewReasoning(text) ||
      /:\/\/|www\./i.test(text)) return false;
  if (text.split(' ').some(token => token.length > 40 || /\/.*\//.test(token))) return false;
  const runs = text.match(/[A-Za-z0-9+/=\-]{20,}/g) ?? [];
  return !runs.some(run => /[A-Za-z]/.test(run) && /[0-9]/.test(run));
}

/** S10 output. A service response must already be in canonical form. */
export const ReviewReasoning = z.string()
  .min(REASONING_MIN_LENGTH).max(REASONING_MAX_LENGTH).regex(reasoningAlphabet).refine(isReviewReasoning);

/** S10 input. Wire length is bounded by the body cap before normalization. */
export const ReviewReasoningInput = z.string()
  .overwrite(normalizeReviewReasoning).refine(isReviewReasoning).describe(REVIEW_FIELD_MEANINGS.reasoning);

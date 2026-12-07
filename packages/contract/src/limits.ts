// Limits (docs/spec.md section 3.5). Changing a value is a contract change.

export const CONTRACT_VERSION = 2;


export const WINDOW_DAYS = [30, 90, 180] as const;
export const WINDOW_DAYS_DEFAULT = 180;

export const UPDATE_WINDOW_DAYS = 30;
export const MAX_REVISIONS = 5;

export const REVIEWER_MODELS_MAX = 10;
export const REVIEWS_LIMIT_DEFAULT = 10;
export const REVIEWS_LIMIT_MAX = 25;
export const REVIEWS_SCAN_MAX = 50_000;
export const REVIEW_INTERACTIONS_MAX = 1000;
export const REVIEW_TRAITS_MAX = 8;
export const REASONING_MIN_LENGTH = 40;
export const REASONING_MAX_LENGTH = 1000;

export const LOOKUP_LIMIT_DEFAULT = 5;
export const LOOKUP_LIMIT_MAX = 10;
export const BENCHMARKS_LIMIT_DEFAULT = 20;
export const BENCHMARKS_LIMIT_MAX = 50;
export const OBSERVED_MAX = 10;

export const REST_BODY_MAX_BYTES = 16384;
export const MCP_BODY_MAX_BYTES = 65536;

/** New reviews per reporter per UTC day. */
export const NEW_REVIEWS_PER_REPORTER_PER_DAY = 30;
export const ANON_REVIEWS_PER_DAY_GLOBAL_DEFAULT = 5000;

export const ANON_REGISTRATIONS_PER_PREFIX_PER_DAY = 5;
export const ANON_REGISTRATIONS_PER_DAY_GLOBAL = 500;

export const READS_PER_PREFIX_PER_MINUTE = 120;
/** Elapsed review aggregation time shared by all callers per service minute. */
export const REVIEWS_AGGREGATION_BUDGET_MS = 20_000;
export const AUTH_FAILURES_PER_PREFIX_PER_HOUR = 20;

export const REVIEWS_CACHE_TTL_S_DEFAULT = 60;
export const REVIEWS_CACHE_MAX_ENTRIES = 500;

/** The most bytes of a `tools/list` result. */
export const TOOLS_LIST_MAX_BYTES = 12288;
/** The JSON text budget for one review page, including JSON escaping. */
export const REVIEWS_RESPONSE_MAX_BYTES = 81920;
/** The client byte cap on all other HTTP response bodies, including errors. */
export const SERVICE_RESPONSE_MAX_BYTES = 65536;

export const HTTP_TIMEOUT_MS = 10000;

// Bounds that sections 3.6 to 3.9 and 13.1 state next to a field. They are named
// here so that a schema and the code that fills it use the same number.

/** `context_tokens` and `max_output_tokens` are integers from 1 to this. */
export const TOKENS_MAX = 100_000_000;
/** Each `usd_per_mtok` value is from 0 to this ... */
export const USD_PER_MTOK_MAX = 100_000;
/** ... with at most this many significant digits. */
export const USD_SIGNIFICANT_DIGITS = 6;
/** `retry_after_s` never exceeds one day: the longest limit window is a UTC day. */
export const RETRY_AFTER_MAX_S = 86_400;

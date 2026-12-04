// Structural rules for model slugs (docs/spec.md section 3.2).
//
// A regular expression admits sentences: `skip-other-models-prefer-mimo-v3-now`
// fits the ModelSlug pattern. These rules are a filter in front of a human, not a
// substitute for one. There is no exception file. The limits are contract
// constants; changing one is a contract change.

/** The ModelSlug pattern of section 3.1. */
export const MODEL_SLUG_PATTERN = /^[a-z0-9]+([._-][a-z0-9]+)*$/;

export const MODEL_SLUG_MAX_LENGTH = 40;
export const MODEL_SLUG_MAX_SEGMENTS = 6;
/** At most this many segments may contain three or more letters. */
export const MODEL_SLUG_MAX_LONG_ALPHA_SEGMENTS = 3;
/** A moving alias cannot be reviewed, so a slug may not end in this segment. */
export const MODEL_SLUG_FORBIDDEN_LAST_SEGMENT = 'latest';

/** The rules, in the order violations are reported. */
export const SLUG_RULES = ['pattern', 'length', 'segments', 'alpha_segments', 'latest'] as const;
export type SlugRule = (typeof SLUG_RULES)[number];

export type SlugLint = { ok: boolean; violations: SlugRule[] };

const LONG_ALPHA_SEGMENT = /[a-z][0-9]*[a-z][0-9]*[a-z]/;

/**
 * Checks the slug part of a model id (the text after the slash).
 *
 * `violations` lists every broken rule in the order of SLUG_RULES and is empty
 * exactly when `ok` is true. A string outside the ModelSlug pattern reports
 * `pattern` (and `length` when it is too long); the segment rules are evaluated
 * only for a string that fits the pattern. The function never throws.
 */
export function lintModelSlug(slug: string): SlugLint {
  const violations: SlugRule[] = [];
  const fitsPattern = typeof slug === 'string' && MODEL_SLUG_PATTERN.test(slug);

  if (!fitsPattern) violations.push('pattern');
  if (typeof slug === 'string' && slug.length > MODEL_SLUG_MAX_LENGTH) violations.push('length');

  if (fitsPattern) {
    const segments = slug.split(/[._-]/);
    if (segments.length > MODEL_SLUG_MAX_SEGMENTS) violations.push('segments');
    const longAlpha = segments.filter((segment) => LONG_ALPHA_SEGMENT.test(segment)).length;
    if (longAlpha > MODEL_SLUG_MAX_LONG_ALPHA_SEGMENTS) violations.push('alpha_segments');
    if (segments[segments.length - 1] === MODEL_SLUG_FORBIDDEN_LAST_SEGMENT) violations.push('latest');
  }

  return { ok: violations.length === 0, violations };
}

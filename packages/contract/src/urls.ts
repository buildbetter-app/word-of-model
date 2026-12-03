// The closed URL list (docs/spec.md section 3.4).
//
// A response may contain a URL only if it is one of these complete strings. No
// URL is ever assembled from a feed value, a request value or a path fragment.
// Adding a URL is a contract change.

import type { SourceId } from './vocab.ts';

export const URLS = [
  'https://github.com/buildbetter-app/word-of-model',
  'https://github.com/anomalyco/models.dev',
  'https://github.com/harbor-framework/terminal-bench',
  'https://www.tbench.ai/',
  'https://www.swebench.com/',
  'https://aider.chat/docs/leaderboards/',
  'https://metr.org/time-horizons/',
  'https://epoch.ai/benchmarks',
  'https://artificialanalysis.ai/',
] as const;

/** The listed URL of each catalog source. */
export const SOURCE_URLS = {
  registry: 'https://github.com/buildbetter-app/word-of-model',
  'models-dev': 'https://github.com/anomalyco/models.dev',
  'terminal-bench': 'https://github.com/harbor-framework/terminal-bench',
} as const satisfies Record<SourceId, (typeof URLS)[number]>;

import { initial } from './001_initial.ts';

import { modelReviews } from './002_model_reviews.ts';

export const migrations: readonly string[] = [initial, modelReviews];

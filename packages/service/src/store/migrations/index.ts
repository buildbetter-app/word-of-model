import { initial } from './001_initial.ts';

import { visibility } from './002_visibility.ts';

export const migrations: readonly string[] = [initial, visibility];

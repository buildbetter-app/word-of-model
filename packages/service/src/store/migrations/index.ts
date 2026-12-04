import { initial } from './001_initial.ts';

import { visibility } from './002_visibility.ts';
import { hexIdentity } from './003_hex_ids.ts';

export const migrations: readonly string[] = [initial, visibility, hexIdentity];

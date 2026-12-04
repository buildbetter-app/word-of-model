import { reportersTable, reviewsTable, reviewIndexes } from './001_initial.ts';
import { visibilityTriggers } from './002_visibility.ts';

const hexIds = (ddl: string, prefix: 'rep' | 'rev') => ddl.replace(
  `length(id) = 24 AND id GLOB '${prefix}_*'`,
  `length(id) = 36 AND substr(id, 1, 4) = '${prefix}_' AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'`,
);

export const hexIdentity = `
DROP TRIGGER reporters_update_visibility;
DROP TRIGGER reporters_delete_visibility;
ALTER TABLE reviews RENAME TO old_reviews;
ALTER TABLE reporters RENAME TO old_reporters;
${hexIds(reportersTable, 'rep')}
${hexIds(reviewsTable, 'rev')}
INSERT INTO reporters
SELECT wom_hex_id(id), token_hash, identity, group_slug, revoked, created_on FROM old_reporters;
INSERT INTO reviews
SELECT wom_hex_id(id), wom_hex_id(reporter_id), revision, idem_hash, body_hash, model_id, harness_id, effort,
       task_type, task_size, finished, checks, first_pass, review_rounds, retries, redone_by_other, merge_state,
       failure_modes, infra_only, created_on, updated_on
  FROM old_reviews;
UPDATE daily_counters SET subject = wom_hex_id(subject) WHERE scope = 'reviews_reporter';
DROP TABLE old_reviews;
DROP TABLE old_reporters;
${reviewIndexes}
CREATE INDEX reviews_by_day ON reviews(created_on);
CREATE INDEX reporters_by_identity_day ON reporters(identity, created_on);
${visibilityTriggers}
`;

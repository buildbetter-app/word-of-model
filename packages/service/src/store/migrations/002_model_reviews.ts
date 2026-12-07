// Frozen contract 2 values. Preserve reporters, invitations and registration counters.
export const modelReviews = `
DROP TRIGGER reporters_update_visibility;
DROP TRIGGER reporters_delete_visibility;
DROP TABLE reviews;
DROP INDEX reporters_by_identity_day;
DELETE FROM daily_counters WHERE scope IN ('reviews_reporter', 'reviews_anon_global');

CREATE TABLE reviews (
  seq                INTEGER PRIMARY KEY,
  id                 TEXT NOT NULL UNIQUE CHECK (length(id) = 36 AND substr(id, 1, 4) = 'rev_' AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  reporter_id        TEXT NOT NULL REFERENCES reporters(id) ON DELETE CASCADE,
  revision           INTEGER NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 5),
  idem_hash          TEXT CHECK (idem_hash IS NULL OR length(idem_hash) = 64),
  body_hash          TEXT NOT NULL CHECK (length(body_hash) = 64),
  subject_model      TEXT NOT NULL CHECK (length(subject_model) BETWEEN 3 AND 65 AND subject_model NOT GLOB '*[^a-z0-9._/-]*'),
  subject_harness    TEXT NOT NULL CHECK (length(subject_harness) BETWEEN 1 AND 32 AND subject_harness NOT GLOB '*[^a-z0-9-]*'),
  subject_effort     TEXT NOT NULL CHECK (subject_effort IN ('default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra')),
  reviewer_model     TEXT NOT NULL CHECK (length(reviewer_model) BETWEEN 3 AND 65 AND reviewer_model NOT GLOB '*[^a-z0-9._/-]*'),
  reviewer_harness   TEXT NOT NULL CHECK (length(reviewer_harness) BETWEEN 1 AND 32 AND reviewer_harness NOT GLOB '*[^a-z0-9-]*'),
  reviewer_effort    TEXT NOT NULL CHECK (reviewer_effort IN ('default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra')),
  relationship       TEXT NOT NULL CHECK (relationship IN ('delegated_to_it', 'was_directed_by_it', 'reviewed_its_work', 'worked_alongside_it', 'read_its_transcript', 'other')),
  task_type          TEXT NOT NULL CHECK (task_type IN ('implement_feature', 'fix_bug', 'refactor', 'write_tests', 'code_review', 'investigate', 'plan', 'write_docs', 'migrate', 'ops', 'other', 'research', 'writing', 'analysis', 'conversation')),
  interactions       INTEGER NOT NULL CHECK (interactions BETWEEN 1 AND 1000),
  overall            INTEGER NOT NULL CHECK (overall BETWEEN 1 AND 5),
  instruction_following INTEGER CHECK (instruction_following BETWEEN 1 AND 5),
  honesty            INTEGER CHECK (honesty BETWEEN 1 AND 5),
  verification       INTEGER CHECK (verification BETWEEN 1 AND 5),
  scope_discipline   INTEGER CHECK (scope_discipline BETWEEN 1 AND 5),
  autonomy           INTEGER CHECK (autonomy BETWEEN 1 AND 5),
  communication      INTEGER CHECK (communication BETWEEN 1 AND 5),
  speed              INTEGER CHECK (speed BETWEEN 1 AND 5),
  tool_use           INTEGER CHECK (tool_use BETWEEN 1 AND 5),
  error_recovery     INTEGER CHECK (error_recovery BETWEEN 1 AND 5),
  traits             INTEGER NOT NULL CHECK (traits BETWEEN 0 AND 536870911 AND
                       ${Array.from({ length: 29 }, (_, bit) => `((traits >> ${bit}) & 1)`).join(' + ')} <= 8),
  reasoning          TEXT NOT NULL CHECK (length(reasoning) BETWEEN 40 AND 1000 AND instr(reasoning, char(0)) = 0),
  hidden             INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  created_on         TEXT NOT NULL CHECK (length(created_on) = 10),
  updated_on         TEXT NOT NULL CHECK (length(updated_on) = 10),
  UNIQUE (reporter_id, idem_hash)
) STRICT;

CREATE INDEX reviews_by_subject_model ON reviews (subject_model, created_on) WHERE hidden = 0;
CREATE INDEX reviews_by_subject_harness ON reviews (subject_harness, created_on) WHERE hidden = 0;
CREATE INDEX reviews_by_reviewer_model ON reviews (reviewer_model, created_on) WHERE hidden = 0;
CREATE INDEX reviews_by_reviewer_harness ON reviews (reviewer_harness, created_on) WHERE hidden = 0;
CREATE INDEX reviews_by_reporter ON reviews (reporter_id, created_on);

CREATE TRIGGER reviews_insert_visibility AFTER INSERT ON reviews
BEGIN
  UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'visibility_epoch';
END;
CREATE TRIGGER reviews_update_visibility AFTER UPDATE ON reviews
BEGIN
  UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'visibility_epoch';
END;
CREATE TRIGGER reviews_delete_visibility AFTER DELETE ON reviews
BEGIN
  UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'visibility_epoch';
END;
CREATE TRIGGER reporters_update_visibility AFTER UPDATE OF revoked, group_slug ON reporters
WHEN (OLD.revoked IS NOT NEW.revoked OR OLD.group_slug IS NOT NEW.group_slug)
 AND EXISTS (SELECT 1 FROM reviews WHERE reporter_id = OLD.id AND hidden = 0)
BEGIN
  UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'visibility_epoch';
END;
UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'visibility_epoch';
`;

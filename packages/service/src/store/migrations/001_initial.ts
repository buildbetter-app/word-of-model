// Generated with the v1 contract enum lists. Keep the literals frozen when the contract evolves.
export const initial = `
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE reporters (
  id          TEXT PRIMARY KEY CHECK (length(id) = 36 AND substr(id, 1, 4) = 'rep_' AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  token_hash  TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  identity    TEXT NOT NULL CHECK (identity IN ('anonymous', 'invite', 'github')),
  group_slug  TEXT CHECK (group_slug IS NULL OR
                          (length(group_slug) BETWEEN 1 AND 32 AND group_slug NOT GLOB '*[^a-z0-9-]*')),
  revoked     INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
  created_on  TEXT NOT NULL CHECK (length(created_on) = 10)
) STRICT;

CREATE TABLE invites (
  code_hash   TEXT PRIMARY KEY CHECK (length(code_hash) = 64),
  group_slug  TEXT NOT NULL CHECK (length(group_slug) BETWEEN 1 AND 32 AND group_slug NOT GLOB '*[^a-z0-9-]*'),
  uses_left   INTEGER NOT NULL CHECK (uses_left >= 0),
  created_on  TEXT NOT NULL CHECK (length(created_on) = 10)
) STRICT;

CREATE TABLE reviews (
  id              TEXT PRIMARY KEY CHECK (length(id) = 36 AND substr(id, 1, 4) = 'rev_' AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  reporter_id     TEXT NOT NULL REFERENCES reporters(id) ON DELETE CASCADE,
  revision        INTEGER NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 5),
  idem_hash       TEXT CHECK (idem_hash IS NULL OR length(idem_hash) = 64),
  body_hash       TEXT NOT NULL CHECK (length(body_hash) = 64),
  model_id        TEXT NOT NULL CHECK (length(model_id) <= 65 AND model_id NOT GLOB '*[^a-z0-9._/-]*'),
  harness_id      TEXT NOT NULL CHECK (length(harness_id) <= 32 AND harness_id NOT GLOB '*[^a-z0-9-]*'),
  effort          TEXT NOT NULL CHECK (effort IN ('default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra')),
  task_type       TEXT NOT NULL CHECK (task_type IN ('implement_feature', 'fix_bug', 'refactor', 'write_tests', 'code_review', 'investigate', 'plan', 'write_docs', 'migrate', 'ops', 'other')),
  task_size       TEXT NOT NULL CHECK (task_size IN ('xs', 's', 'm', 'l', 'xl')),
  finished        TEXT NOT NULL CHECK (finished IN ('full', 'partial', 'none')),
  checks          INTEGER NOT NULL CHECK (checks BETWEEN 0 AND 63),
  first_pass      INTEGER CHECK (first_pass IN (0, 1)),
  review_rounds   INTEGER NOT NULL CHECK (review_rounds BETWEEN 0 AND 20),
  retries         INTEGER NOT NULL CHECK (retries BETWEEN 0 AND 20),
  redone_by_other INTEGER NOT NULL CHECK (redone_by_other IN (0, 1)),
  merge_state     TEXT NOT NULL CHECK (merge_state IN ('merged', 'rejected', 'pending', 'not_applicable')),
  failure_modes   INTEGER NOT NULL CHECK (failure_modes BETWEEN 0 AND 131071),
  infra_only      INTEGER NOT NULL CHECK (infra_only IN (0, 1)),
  created_on      TEXT NOT NULL CHECK (length(created_on) = 10),
  updated_on      TEXT NOT NULL CHECK (length(updated_on) = 10),
  UNIQUE (reporter_id, idem_hash)
) STRICT;

CREATE INDEX reviews_by_model    ON reviews (model_id, created_on);
CREATE INDEX reviews_by_harness  ON reviews (harness_id, created_on);
CREATE INDEX reviews_by_reporter ON reviews (reporter_id, created_on);

CREATE TABLE daily_counters (
  day     TEXT NOT NULL CHECK (length(day) = 10),
  scope   TEXT NOT NULL CHECK (scope IN ('reviews_reporter', 'reviews_anon_global',
                                         'registrations_prefix', 'registrations_anon_global')),
  subject TEXT NOT NULL,
  n       INTEGER NOT NULL CHECK (n >= 0),
  PRIMARY KEY (day, scope, subject)
) STRICT;

INSERT INTO meta (key, value) VALUES ('visibility_epoch', '0'), ('last_utc_day', '2000-01-01');

CREATE TRIGGER reporters_update_visibility
AFTER UPDATE OF revoked, group_slug ON reporters
WHEN OLD.identity = 'invite' AND (OLD.revoked = 0 OR NEW.revoked = 0)
 AND (OLD.revoked IS NOT NEW.revoked OR OLD.group_slug IS NOT NEW.group_slug)
 AND EXISTS (SELECT 1 FROM reviews WHERE reporter_id = OLD.id)
BEGIN
  UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'visibility_epoch';
END;
CREATE TRIGGER reporters_delete_visibility
BEFORE DELETE ON reporters
WHEN OLD.identity = 'invite' AND OLD.revoked = 0
 AND EXISTS (SELECT 1 FROM reviews WHERE reporter_id = OLD.id)
BEGIN
  UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'visibility_epoch';
END;
CREATE INDEX reviews_by_day ON reviews(created_on);
CREATE INDEX reporters_by_identity_day ON reporters(identity, created_on);
`;

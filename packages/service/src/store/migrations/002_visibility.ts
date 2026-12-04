export const visibilityTriggers = `CREATE TRIGGER reporters_update_visibility
AFTER UPDATE OF revoked, group_slug ON reporters
WHEN OLD.revoked IS NOT NEW.revoked OR OLD.group_slug IS NOT NEW.group_slug
BEGIN
  UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'visibility_epoch';
END;
CREATE TRIGGER reporters_delete_visibility
AFTER DELETE ON reporters
BEGIN
  UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'visibility_epoch';
END;`;

export const visibility = `
INSERT INTO meta (key, value) VALUES ('visibility_epoch', '0');
INSERT INTO meta (key, value)
SELECT 'last_utc_day', MAX(day) FROM (
  SELECT '2000-01-01' AS day UNION ALL SELECT MAX(day) FROM daily_counters
  UNION ALL SELECT MAX(created_on) FROM reporters
  UNION ALL SELECT MAX(updated_on) FROM reviews
);
${visibilityTriggers}
CREATE INDEX reviews_by_day ON reviews(created_on);
CREATE INDEX reporters_by_identity_day ON reporters(identity, created_on);
`;

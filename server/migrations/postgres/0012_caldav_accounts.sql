-- CalDAV accounts of a user (iCloud, Nextcloud…), set once in the general settings (server
-- only, never synced or exported). `secret` holds the password, encrypted with the server key.
CREATE TABLE IF NOT EXISTS caldav_account (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  server     TEXT NOT NULL,
  username   TEXT NOT NULL,
  secret     TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS caldav_account_by_user ON caldav_account(user_id);

-- The account a CalDAV calendar is read with. Feeds linked before accounts existed get
-- theirs when the server starts.
ALTER TABLE calendar_feed ADD COLUMN account_id TEXT

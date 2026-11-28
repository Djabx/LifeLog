-- Where an event comes from when a calendar brought it (JSON: feed, cal, uid, note), NULL otherwise.
ALTER TABLE event ADD COLUMN source TEXT;

-- Calendars linked to a tracker (server only, never synced or exported).
-- `secret` holds the link or the CalDAV credentials, encrypted with the server key.
CREATE TABLE IF NOT EXISTS calendar_feed (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  tracker_id   TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('link','caldav')),
  name         TEXT NOT NULL,
  hint         TEXT NOT NULL,
  secret       TEXT NOT NULL,
  include_past INTEGER NOT NULL DEFAULT 1,
  title_filter TEXT,
  created_at   TEXT NOT NULL,
  last_sync_at TEXT,
  last_error   TEXT,
  stats        TEXT
);
CREATE INDEX IF NOT EXISTS calendar_feed_by_user ON calendar_feed(user_id)

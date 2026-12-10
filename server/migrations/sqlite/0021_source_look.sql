-- Name and icon the user gives to a source of entries (manual, Lichess, Apple Health, Strava, a forge
-- account, a calendar…), one row per source key (`health`, `strava`, `forge:<id>`, `cal:<id>`…).
-- Synced like the other tables. An empty name and icon mean « the default ».
CREATE TABLE IF NOT EXISTS source_look (
  user_id    TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  id         TEXT NOT NULL,
  name       TEXT,
  icon       TEXT,
  updated_at TEXT NOT NULL,
  device_id  TEXT NOT NULL,
  server_seq INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS source_look_seq ON source_look(user_id, server_seq);

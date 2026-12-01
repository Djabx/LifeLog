-- Forge accounts (GitHub, GitLab, Forgejo/Gitea) of a user, set once in the general
-- settings (server only, never synced or exported). `secret` holds the access token,
-- encrypted with the server key, and `emails` (JSON array) the addresses the forge knows.
CREATE TABLE IF NOT EXISTS forge_account (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('github','gitlab','forgejo')),
  base_url   TEXT NOT NULL,
  login      TEXT NOT NULL,
  secret     TEXT NOT NULL,
  emails     TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS forge_account_by_user ON forge_account(user_id);

-- A forge account feeding a tracker: its commits become entries. `emails` (JSON array)
-- are the author addresses that count. `since` is where the history starts (NULL: all
-- of it), and `resume_at` where the next reading picks up (the start of the last good one).
CREATE TABLE IF NOT EXISTS forge_link (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  tracker_id   TEXT NOT NULL,
  account_id   TEXT NOT NULL REFERENCES forge_account(id) ON DELETE CASCADE,
  emails       TEXT NOT NULL,
  since        TEXT,
  resume_at    TEXT,
  created_at   TEXT NOT NULL,
  last_sync_at TEXT,
  last_error   TEXT,
  stats        TEXT
);
CREATE INDEX IF NOT EXISTS forge_link_by_user ON forge_link(user_id)

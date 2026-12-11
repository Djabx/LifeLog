-- The accounts of the connectors that are described by their manifest alone (see accounts.rs):
-- what identifies the account and its secrets (sealed) come from the manifest's `form`, and a link
-- ties an account to a tracker with the manifest's `settings`. `state` is what the connector keeps
-- from one reading to the next (JSON).
CREATE TABLE IF NOT EXISTS connector_account (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  connector    TEXT NOT NULL,
  name         TEXT NOT NULL,
  settings     TEXT NOT NULL,
  secret       TEXT,
  state        TEXT,
  created_at   TEXT NOT NULL,
  last_sync_at TEXT,
  last_error   TEXT,
  stats        TEXT
);
CREATE INDEX IF NOT EXISTS connector_account_user ON connector_account (user_id, connector);
CREATE TABLE IF NOT EXISTS connector_link (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES connector_account(id) ON DELETE CASCADE,
  connector  TEXT NOT NULL,
  tracker_id TEXT NOT NULL,
  settings   TEXT NOT NULL,
  state      TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS connector_link_account ON connector_link (account_id)

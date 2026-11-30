-- Outgoing webhooks: addresses the server calls when an entry of a tracker changes
-- (server only, never synced or exported). `secret` signs the JSON format, encrypted
-- with the server key. Chat formats have none.
CREATE TABLE IF NOT EXISTS out_hook (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  tracker_id      TEXT NOT NULL,
  name            TEXT NOT NULL,
  url             TEXT NOT NULL,
  format          TEXT NOT NULL CHECK (format IN ('json','discord','slack','ntfy')),
  events          TEXT NOT NULL,
  include_note    INTEGER NOT NULL DEFAULT 0,
  lang            TEXT NOT NULL DEFAULT 'fr',
  secret          TEXT,
  enabled         INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  last_attempt_at TEXT,
  last_status     INTEGER,
  failing_since   TEXT
);
CREATE INDEX IF NOT EXISTS out_hook_by_tracker ON out_hook(user_id, tracker_id);

-- One row per attempt. A pending one has no `at` yet and is due at `next_at`.
-- `payload` is kept only while the call is pending: a note never stays here once sent.
CREATE TABLE IF NOT EXISTS out_delivery (
  id          TEXT PRIMARY KEY,
  hook_id     TEXT NOT NULL REFERENCES out_hook(id) ON DELETE CASCADE,
  msg_id      TEXT NOT NULL,
  event_id    TEXT,
  event_type  TEXT NOT NULL,
  payload     TEXT,
  attempt     INTEGER NOT NULL,
  next_at     TEXT,
  at          TEXT,
  status      INTEGER,
  duration_ms INTEGER,
  error       TEXT
);
CREATE INDEX IF NOT EXISTS out_delivery_due ON out_delivery(next_at);
CREATE INDEX IF NOT EXISTS out_delivery_by_hook ON out_delivery(hook_id, at);
CREATE INDEX IF NOT EXISTS out_delivery_by_event ON out_delivery(event_id)

-- Files attached to entries: the row only (what it is, where it belongs). The content sits in
-- the attachments directory, one file per distinct content, tracked by the blob table.
CREATE TABLE IF NOT EXISTS attachment (
  user_id    TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  id         TEXT NOT NULL,
  event_id   TEXT NOT NULL,
  kind       TEXT NOT NULL,
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  sha256     TEXT NOT NULL,
  thumb      TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  device_id  TEXT NOT NULL,
  server_seq INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS attachment_seq ON attachment(user_id, server_seq);
CREATE INDEX IF NOT EXISTS attachment_event ON attachment(user_id, event_id);
CREATE INDEX IF NOT EXISTS attachment_sha ON attachment(user_id, sha256);

-- Contents received from the devices, for the quota (the same content is stored once per user).
CREATE TABLE IF NOT EXISTS blob (
  user_id    TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  sha256     TEXT NOT NULL,
  size       INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, sha256)
);

-- Permanent erasures may now name an attachment: SQLite cannot change a CHECK, so the table is rebuilt.
CREATE TABLE purge_new (
  user_id    TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  id         TEXT NOT NULL,
  tbl        TEXT NOT NULL CHECK (tbl IN ('tracker','tracker_field','event','attachment')),
  updated_at TEXT NOT NULL,
  device_id  TEXT NOT NULL,
  server_seq INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
INSERT INTO purge_new SELECT user_id, id, tbl, updated_at, device_id, server_seq FROM purge;
DROP TABLE purge;
ALTER TABLE purge_new RENAME TO purge;
CREATE INDEX IF NOT EXISTS purge_seq ON purge(user_id, server_seq);

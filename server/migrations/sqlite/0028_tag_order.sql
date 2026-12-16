-- The order the user gives to the tags (the chips of the home screen), one row per tag name.
-- Synced like the other tables, never exported. A tag without a row comes after the ordered ones,
-- in the order it first appears.
CREATE TABLE IF NOT EXISTS tag_order (
  user_id    TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  id         TEXT NOT NULL,
  position   INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  device_id  TEXT NOT NULL,
  server_seq INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS tag_order_seq ON tag_order(user_id, server_seq);

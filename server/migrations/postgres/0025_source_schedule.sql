-- How often the server reads the accounts of a kind of source (`forge`, `calendar`, `lichess`, `steam`…)
-- for a user, in minutes. No row: the connector's own interval (its manifest).
CREATE TABLE IF NOT EXISTS source_schedule (
  user_id   TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  kind      TEXT NOT NULL,
  every_min INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind)
)

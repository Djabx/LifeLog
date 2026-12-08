-- The Lichess account of a user (games and puzzles become entries of two trackers).
-- `secret` is the personal token (puzzle:read), encrypted with the server key, or empty.
-- `games_since` / `puzzles_since` are where the next reading starts (ms since the epoch).
CREATE TABLE IF NOT EXISTS lichess_account (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL UNIQUE REFERENCES app_user(id) ON DELETE CASCADE,
  username       TEXT NOT NULL,
  base_url       TEXT NOT NULL,
  secret         TEXT NOT NULL,
  games_tracker  TEXT,
  puzzles_tracker TEXT,
  lang           TEXT NOT NULL,
  games_since    BIGINT,
  puzzles_since  BIGINT,
  created_at     TEXT NOT NULL,
  last_sync_at   TEXT,
  last_error     TEXT,
  stats          TEXT
)

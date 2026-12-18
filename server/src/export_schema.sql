-- Schéma du fichier d'export, identique à app/src/lib/db/schema.ts (DATA_SCHEMA).
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tile (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  icon         TEXT,
  color        TEXT,
  polarity     TEXT NOT NULL CHECK (polarity IN ('good','bad','neutral')),
  display_mode TEXT NOT NULL CHECK (display_mode IN ('abstinence','frequency')),
  goal_kind    TEXT CHECK (goal_kind IN ('max','min')),
  goal_count   INTEGER,
  goal_period  TEXT CHECK (goal_period IN ('day','week','month')),
  sort_order   REAL NOT NULL DEFAULT 0,
  archived_at  TEXT,
  achievements INTEGER,
  -- Taille de la tuile : NULL = automatique, sinon small, normal, wide ou tall.
  size         TEXT,
  -- Mettre en avant le prochain événement prévu (compte à rebours) : NULL ou 0 = non, 1 = oui.
  show_next    INTEGER,
  -- Period tile, with a start and an end (sleep, fasting): NULL or 0 = no, 1 = yes.
  span         INTEGER,
  -- What the tile shows big: NULL = automatic. See app/src/lib/domain/display.ts.
  display      TEXT,
  -- Entries also typed by hand (+1): NULL or 1 = yes, 0 = no (external data only).
  manual       INTEGER,
  -- Free-text group shown as a chip on the home screen (e.g. "Apple Health"). NULL = none.
  grp          TEXT,
  -- Tags (JSON array of names, e.g. ["Sport","Health"]). NULL = read `grp`.
  tags         TEXT,
  -- Pinned on the home screen (shown as a tile): 1 = yes, NULL = no.
  pinned       INTEGER,
  -- Hide the +1 button on the home tile and row: 1 = hidden, NULL = shown.
  hide_log     INTEGER,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT,
  device_id    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tile_field (
  id           TEXT PRIMARY KEY,
  tile_id   TEXT NOT NULL REFERENCES tile(id),
  name         TEXT NOT NULL,
  unit         TEXT,
  sort_order   REAL NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT,
  device_id    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS field_by_tile ON tile_field(tile_id);

CREATE TABLE IF NOT EXISTS event (
  id           TEXT PRIMARY KEY,
  tile_id   TEXT NOT NULL REFERENCES tile(id),
  occurred_at  TEXT NOT NULL,
  tz_offset    INTEGER NOT NULL,
  measures     TEXT,
  note         TEXT,
  -- End of a period (UTC instant), for a period tile. NULL: an instant, or a period still running.
  ended_at     TEXT,
  -- Calendar an event comes from (JSON: feed, cal, uid, note). NULL: entered in LifeLog.
  source       TEXT,
  -- Event that shows the same fact (a run read from two sources). NULL: its own fact.
  same_as      TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT,
  device_id    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS event_by_tile_time ON event(tile_id, occurred_at);
CREATE INDEX IF NOT EXISTS event_by_updated ON event(updated_at);

-- The user's own settings, synced like the data: the name and icon given to a source of entries
-- (by source key: health, strava, forge:<id>...) and the place of each tag among the home chips.
CREATE TABLE IF NOT EXISTS source_look (
  id         TEXT PRIMARY KEY,
  name       TEXT,
  icon       TEXT,
  updated_at TEXT NOT NULL,
  device_id  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tag_order (
  id         TEXT PRIMARY KEY,
  name       TEXT,
  position   INTEGER NOT NULL,
  deleted    INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  device_id  TEXT NOT NULL
);

-- Schéma du fichier d'export, identique à app/src/lib/db/schema.ts (DATA_SCHEMA).
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tracker (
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
  tile         TEXT,
  -- Mettre en avant le prochain événement prévu (compte à rebours) : NULL ou 0 = non, 1 = oui.
  show_next    INTEGER,
  -- Compteur de périodes, avec un début et une fin (sommeil, jeûne) : NULL ou 0 = non, 1 = oui.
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

CREATE TABLE IF NOT EXISTS tracker_field (
  id           TEXT PRIMARY KEY,
  tracker_id   TEXT NOT NULL REFERENCES tracker(id),
  name         TEXT NOT NULL,
  unit         TEXT,
  sort_order   REAL NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT,
  device_id    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS field_by_tracker ON tracker_field(tracker_id);

CREATE TABLE IF NOT EXISTS event (
  id           TEXT PRIMARY KEY,
  tracker_id   TEXT NOT NULL REFERENCES tracker(id),
  occurred_at  TEXT NOT NULL,
  tz_offset    INTEGER NOT NULL,
  measures     TEXT,
  note         TEXT,
  -- Fin d'une période (instant UTC), pour un compteur de périodes. NULL : instant, ou période en cours.
  ended_at     TEXT,
  -- Calendar an event comes from (JSON: feed, cal, uid, note). NULL: entered in LifeLog.
  source       TEXT,
  -- Entry that shows the same fact (a run read from two sources). NULL: its own fact.
  same_as      TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT,
  device_id    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS event_by_tracker_time ON event(tracker_id, occurred_at);
CREATE INDEX IF NOT EXISTS event_by_updated ON event(updated_at);

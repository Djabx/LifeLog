/** Version du schéma de données (base locale et fichiers d'export). */
export const SCHEMA_VERSION = 1;

/** Tables synchronisées et exportées, dans l'ordre d'insertion (clés étrangères). */
export const SYNC_TABLES = ['tracker', 'tracker_field', 'event'] as const;
export type SyncTable = (typeof SYNC_TABLES)[number];

export const COLUMNS: Record<SyncTable, readonly string[]> = {
  tracker: [
    'id', 'name', 'icon', 'color', 'polarity', 'display_mode',
    'goal_kind', 'goal_count', 'goal_period', 'sort_order', 'archived_at', 'achievements', 'tile', 'show_next', 'span', 'display', 'manual', 'grp', 'pinned', 'hide_log',
    'created_at', 'updated_at', 'deleted_at', 'device_id',
  ],
  tracker_field: [
    'id', 'tracker_id', 'name', 'unit', 'sort_order',
    'created_at', 'updated_at', 'deleted_at', 'device_id',
  ],
  event: [
    'id', 'tracker_id', 'occurred_at', 'tz_offset', 'measures', 'note', 'ended_at', 'source',
    'created_at', 'updated_at', 'deleted_at', 'device_id',
  ],
};

/** Schéma commun : base locale, fichier d'export. */
export const DATA_SCHEMA = `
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
  -- Trophées : NULL = selon le type de compteur, 0 = non, 1 = oui.
  achievements INTEGER,
  -- Taille de la tuile : NULL = automatique, sinon small, normal, wide ou tall.
  tile         TEXT,
  -- Mettre en avant le prochain événement prévu (compte à rebours) : NULL ou 0 = non, 1 = oui.
  show_next    INTEGER,
  -- Compteur de périodes, avec un début et une fin (sommeil, jeûne) : NULL ou 0 = non, 1 = oui.
  span         INTEGER,
  -- What the tile shows big: NULL = automatic, else since, count, span, next, avg, goal,
  -- or measure:<field id>:last / measure:<field id>:sum:<day|week|month>.
  display      TEXT,
  -- Entries also typed by hand (+1): NULL or 1 = yes, 0 = no (fed by external data).
  manual       INTEGER,
  -- Free-text group shown as a chip on the home screen. NULL = none.
  grp          TEXT,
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
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT,
  device_id    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS event_by_tracker_time ON event(tracker_id, occurred_at);
CREATE INDEX IF NOT EXISTS event_by_updated ON event(updated_at);
`;

/** Colonnes ajoutées après la création du schéma : ajoutées aux bases existantes. */
export const ADDED_COLUMNS: { table: SyncTable; column: string; type: string }[] = [
  { table: 'tracker', column: 'achievements', type: 'INTEGER' },
  { table: 'tracker', column: 'tile', type: 'TEXT' },
  { table: 'tracker', column: 'show_next', type: 'INTEGER' },
  { table: 'tracker', column: 'span', type: 'INTEGER' },
  { table: 'event', column: 'ended_at', type: 'TEXT' },
  { table: 'tracker', column: 'display', type: 'TEXT' },
  { table: 'event', column: 'source', type: 'TEXT' },
  { table: 'tracker', column: 'manual', type: 'INTEGER' },
  { table: 'tracker', column: 'grp', type: 'TEXT' },
  { table: 'tracker', column: 'pinned', type: 'INTEGER' },
  { table: 'tracker', column: 'hide_log', type: 'INTEGER' },
];

/**
 * Effacements définitifs : seul l'identifiant de la ligne effacée reste (avec la table et
 * l'estampille), pour que l'effacement se propage et qu'aucun appareil ne la ressuscite.
 * Synchronisée, mais jamais exportée : un export ne contient que des données.
 */
export const PURGE_TABLES = ['tracker', 'tracker_field', 'event', 'attachment'] as const;
export const PURGE_COLUMNS = ['id', 'tbl', 'updated_at', 'device_id'] as const;
export const PURGE_SCHEMA = `
CREATE TABLE IF NOT EXISTS purge (
  id         TEXT PRIMARY KEY,
  tbl        TEXT NOT NULL CHECK (tbl IN ('tracker','tracker_field','event','attachment')),
  updated_at TEXT NOT NULL,
  device_id  TEXT NOT NULL
);
`;

/** Columns of an attachment row that travel through the sync (`uploaded` and `held` stay on the device). */
export const ATTACHMENT_COLUMNS = ['id', 'event_id', 'kind', 'name', 'mime', 'size', 'sha256', 'thumb', 'created_at', 'updated_at', 'device_id'] as const;

/** Columns added to the attachment table after its first version. */
export const ATTACHMENT_ADDED = [
  { column: 'updated_at', type: "TEXT NOT NULL DEFAULT ''" },
  { column: 'device_id', type: "TEXT NOT NULL DEFAULT ''" },
  { column: 'uploaded', type: 'INTEGER NOT NULL DEFAULT 0' },
  { column: 'held', type: 'INTEGER NOT NULL DEFAULT 1' },
] as const;

/** Tables locales (les fichiers joints se synchronisent à part, leurs lignes seulement). */
export const LOCAL_SCHEMA = `
-- Files attached to entries (their content lives in the blob store, named by sha256).
CREATE TABLE IF NOT EXISTS attachment (
  id         TEXT PRIMARY KEY,
  event_id   TEXT NOT NULL,
  kind       TEXT NOT NULL,
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  sha256     TEXT NOT NULL,
  thumb      TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT '',
  device_id  TEXT NOT NULL DEFAULT '',
  -- Local only: the server holds this content / this device holds it.
  uploaded   INTEGER NOT NULL DEFAULT 0,
  held       INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS attachment_by_event ON attachment(event_id);
CREATE INDEX IF NOT EXISTS attachment_by_sha ON attachment(sha256);

CREATE TABLE IF NOT EXISTS sync_state (
  server_url   TEXT PRIMARY KEY,
  cursor       INTEGER NOT NULL DEFAULT 0,
  pushed_hlc   TEXT NOT NULL DEFAULT '',
  last_sync_at TEXT
);
`;

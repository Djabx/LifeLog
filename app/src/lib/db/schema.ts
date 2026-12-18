/** Data schema version (local database and export files). */
/** 2: counters are called tiles (tables, columns and keys). Version 1 files still import. */
export const SCHEMA_VERSION = 2;

/** The tables that carry the data (the ones a partial export filters), in insertion order (foreign keys). */
export const DATA_TABLES = ['tile', 'tile_field', 'event'] as const;
export type DataTable = (typeof DATA_TABLES)[number];

/**
 * Every synced table, in the order the server applies them (erasures first, attachments after their
 * entries). One list: the sync, the merge and the clock read it, and a test checks it against
 * `docs/sync-columns.json`, so a table added on one side only fails there.
 */
export const SYNCED_TABLES = [
  'purge',
  'tile',
  'tile_field',
  'event',
  'attachment',
  'source_look',
  'tag_order',
] as const;

export const COLUMNS: Record<DataTable, readonly string[]> = {
  tile: [
    'id',
    'name',
    'icon',
    'color',
    'polarity',
    'display_mode',
    'goal_kind',
    'goal_count',
    'goal_period',
    'sort_order',
    'archived_at',
    'achievements',
    'size',
    'show_next',
    'span',
    'display',
    'manual',
    'grp',
    'tags',
    'pinned',
    'hide_log',
    'created_at',
    'updated_at',
    'deleted_at',
    'device_id',
  ],
  tile_field: ['id', 'tile_id', 'name', 'unit', 'sort_order', 'created_at', 'updated_at', 'deleted_at', 'device_id'],
  event: [
    'id',
    'tile_id',
    'occurred_at',
    'tz_offset',
    'measures',
    'note',
    'ended_at',
    'source',
    'same_as',
    'created_at',
    'updated_at',
    'deleted_at',
    'device_id',
  ],
};

/** Common schema: local database, export file. */
export const DATA_SCHEMA = `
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
  -- Trophies: NULL = by tile type, 0 = no, 1 = yes.
  achievements INTEGER,
  -- Tile size: NULL = automatic, otherwise small, normal, wide or tall.
  size         TEXT,
  -- Highlight the next planned event (countdown): NULL or 0 = no, 1 = yes.
  show_next    INTEGER,
  -- Span tile, with a start and an end (sleep, fasting): NULL or 0 = no, 1 = yes.
  span         INTEGER,
  -- What the tile shows big: NULL = automatic, else since, count, span, next, avg, goal,
  -- or measure:<field id>:last / measure:<field id>:sum:<day|week|month>.
  display      TEXT,
  -- Entries also typed by hand (+1): NULL or 1 = yes, 0 = no (fed by external data).
  manual       INTEGER,
  -- Free-text group shown as a chip on the home screen. NULL = none.
  grp          TEXT,   -- legacy: mirrors the first tag
  tags         TEXT,   -- JSON array of tag names; NULL = read grp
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
  -- End of a span (UTC instant), for a span tile. NULL: an instant, or a span in progress.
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
`;

/** Columns added after the schema was created: added to existing databases. */
export const ADDED_COLUMNS: { table: DataTable; column: string; type: string }[] = [
  { table: 'tile', column: 'achievements', type: 'INTEGER' },
  { table: 'tile', column: 'size', type: 'TEXT' },
  { table: 'tile', column: 'show_next', type: 'INTEGER' },
  { table: 'tile', column: 'span', type: 'INTEGER' },
  { table: 'event', column: 'ended_at', type: 'TEXT' },
  { table: 'tile', column: 'display', type: 'TEXT' },
  { table: 'event', column: 'source', type: 'TEXT' },
  { table: 'event', column: 'same_as', type: 'TEXT' },
  { table: 'tile', column: 'manual', type: 'INTEGER' },
  { table: 'tile', column: 'grp', type: 'TEXT' },
  { table: 'tile', column: 'tags', type: 'TEXT' },
  { table: 'tile', column: 'pinned', type: 'INTEGER' },
  { table: 'tile', column: 'hide_log', type: 'INTEGER' },
];

/**
 * Permanent erasures: only the id of the erased row remains (with the table and
 * the timestamp), so that the erasure propagates and no device brings it back.
 * Synced, but never exported: an export contains only data.
 */
export const PURGE_TABLES = ['tile', 'tile_field', 'event', 'attachment'] as const;
export const PURGE_COLUMNS = ['id', 'tbl', 'updated_at', 'device_id', 'lifted'] as const;
export const PURGE_SCHEMA = `
CREATE TABLE IF NOT EXISTS purge (
  id         TEXT PRIMARY KEY,
  tbl        TEXT NOT NULL CHECK (tbl IN ('tile','tile_field','event','attachment')),
  updated_at TEXT NOT NULL,
  device_id  TEXT NOT NULL,
  -- 1: the erasure was lifted (what a file brings back may be kept); 0: erased for good.
  lifted     INTEGER NOT NULL DEFAULT 0
);
`;

/** Columns of an attachment row that travel through the sync (`uploaded` and `held` stay on the device). */
export const ATTACHMENT_COLUMNS = [
  'id',
  'event_id',
  'kind',
  'name',
  'mime',
  'size',
  'sha256',
  'thumb',
  'created_at',
  'updated_at',
  'device_id',
] as const;

/** Columns of a source look (name and icon of a source of entries); it syncs like the rest and is exported. */
export const SOURCE_LOOK_COLUMNS = ['id', 'name', 'icon', 'updated_at', 'device_id'] as const;

/** Columns of a tag's place in the home chips; it syncs like the rest and is exported. */
export const TAG_ORDER_COLUMNS = ['id', 'name', 'position', 'deleted', 'updated_at', 'device_id'] as const;

/** Columns added to the tag order table after its first version. */
export const TAG_ORDER_ADDED = [
  { column: 'name', type: 'TEXT' },
  { column: 'deleted', type: 'INTEGER NOT NULL DEFAULT 0' },
] as const;

/** Columns added to the attachment table after its first version. */
export const ATTACHMENT_ADDED = [
  { column: 'updated_at', type: "TEXT NOT NULL DEFAULT ''" },
  { column: 'device_id', type: "TEXT NOT NULL DEFAULT ''" },
  { column: 'uploaded', type: 'INTEGER NOT NULL DEFAULT 0' },
  { column: 'held', type: 'INTEGER NOT NULL DEFAULT 1' },
] as const;

/**
 * The user's own settings, which sync like the data and travel in exports: the name and icon of a
 * source of entries, and the place of each tag among the home chips. Both the local database and an
 * export file hold them (a partial export leaves them empty).
 */
export const SETTINGS_SCHEMA = `
-- The name and icon the user gave to a source of entries, by source key (hand, health, strava, forge:<id>…).
CREATE TABLE IF NOT EXISTS source_look (
  id         TEXT PRIMARY KEY,
  name       TEXT,
  icon       TEXT,
  updated_at TEXT NOT NULL,
  device_id  TEXT NOT NULL
);

-- The place the user gave to each tag among the home chips, by tag name (lowercase).
CREATE TABLE IF NOT EXISTS tag_order (
  id         TEXT PRIMARY KEY,
  name       TEXT,
  position   INTEGER NOT NULL,
  deleted    INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  device_id  TEXT NOT NULL
);
`;

/** Local tables (attached files sync separately, only their rows do), and the settings. */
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

${SETTINGS_SCHEMA}

CREATE TABLE IF NOT EXISTS sync_state (
  server_url   TEXT PRIMARY KEY,
  cursor       INTEGER NOT NULL DEFAULT 0,
  pushed_hlc   TEXT NOT NULL DEFAULT '',
  last_sync_at TEXT
);
`;

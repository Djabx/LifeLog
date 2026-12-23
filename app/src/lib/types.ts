export type Polarity = 'good' | 'bad' | 'neutral';
export type DisplayMode = 'abstinence' | 'frequency';
export type GoalKind = 'max' | 'min';
export type Period = 'day' | 'week' | 'month';
/** Display periods: those of the goals, plus the year. */
export type ChartPeriod = Period | 'year';
/** Size of a tile on the home screen. */
export type TileSize = 'small' | 'normal' | 'wide' | 'tall';

export interface SyncMeta {
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  device_id: string;
}

export interface Tile extends SyncMeta {
  id: string;
  name: string;
  icon: string | null;
  color: string | null;
  polarity: Polarity;
  display_mode: DisplayMode;
  goal_kind: GoalKind | null;
  goal_count: number | null;
  goal_period: Period | null;
  sort_order: number;
  archived_at: string | null;
  /** Trophies: null = by tile type, 0 = no, 1 = yes. */
  achievements?: number | null;
  /** Tile size: null = automatic (by type). */
  size?: TileSize | null;
  /** Show the next planned event big on the tile (a countdown), rather than the past. */
  show_next?: number | null;
  /** Tracks periods, with a start and an end (sleep, fasting): 1. Instant events otherwise. */
  span?: number | null;
  /** What the tile shows big: null = automatic. See `domain/display.ts`. */
  display?: string | null;
  /** Entries also typed by hand (the +1 button): null or 1 = yes, 0 = no (fed by external data). */
  manual?: number | null;
  /** Legacy single group: mirrors the first tag (older clients only know this one). Use `tagsOf`. */
  grp?: string | null;
  /** Tags (several per tile): JSON array of names. null = read `grp` (legacy). Use `tagsOf`. */
  tags?: string | null;
  /** Pinned on the home screen: shown as a tile while the rest becomes a compact list. 1 = yes. */
  pinned?: number | null;
  /** Hide the +1 / start-stop button on the home tile and row (the tile page keeps it). 1 = hidden. */
  hide_log?: number | null;
}

export interface TileField extends SyncMeta {
  id: string;
  tile_id: string;
  name: string;
  unit: string | null;
  sort_order: number;
}

/** Measures of an event: field id → value. */
export type Measures = Record<string, number>;

/**
 * The sync stamps are optional: the lists the screens keep in memory leave them out (tens of
 * thousands of entries, and nothing on screen reads them).
 */
export interface LifeEvent extends Partial<SyncMeta> {
  id: string;
  tile_id: string;
  occurred_at: string;
  tz_offset: number;
  measures: Measures | null;
  note: string | null;
  /** End of a period (span tiles). Null: an instant event, or a period still running. */
  ended_at?: string | null;
  /** Calendar the event comes from (JSON, see `connectors/calendar/app/ics.ts`). Null: entered in LifeLog. */
  source?: string | null;
  /** The entry that shows the same fact (a run read from two sources); null: its own fact. */
  same_as?: string | null;
  /** Read only, never stored: the `source` of each entry folded into this one (null: typed by hand). */
  folded_sources?: (string | null)[];
}

/** Raw row as stored / exchanged (measures as JSON text). */
export type Row = Record<string, string | number | null>;

export interface ChangeSet {
  tile: Row[];
  tile_field: Row[];
  event: Row[];
  /** Files attached to entries (rows only: contents go through the server's blob routes). Not in exports. */
  attachment?: Row[];
  /** Permanent erasures (ids only). Absent from exports. */
  purge?: Row[];
  /** Names and icons of the sources of entries. In full exports (not in partial ones). */
  source_look?: Row[];
  /** The order of the tags among the home chips. Same remark. */
  tag_order?: Row[];
}

/** A tag's row: its place among the home chips, and whether it was deleted (a tag no tile carries lives only here). */
export interface TagRow {
  /** The tag name in lowercase. */
  id: string;
  /** The name as written; null on rows from before tags could be created. */
  name: string | null;
  position: number;
  deleted: number;
}

/** What a file brings that had been erased for good, for one tile. */
export interface ErasedGroup {
  tile_id: string;
  name: string;
  events: number;
  /** The erased ids to lift to bring it back. */
  ids: string[];
}

export interface MergeSummary {
  inserted: number;
  updated: number;
  ignored: number;
  /** Tiles present in the file but deleted here since: they stay in the trash. */
  stillDeleted: number;
  byTable: Record<string, { inserted: number; updated: number; ignored: number }>;
  /** Why rows were skipped, with how many each: invalid, erased, same-or-newer, or the database's error. */
  reasons?: Record<string, number>;
  /** Erased for good and brought by the file, to offer to restore. */
  erased?: ErasedGroup[];
}

export type TileInput = Pick<
  Tile,
  | 'name'
  | 'icon'
  | 'color'
  | 'polarity'
  | 'display_mode'
  | 'goal_kind'
  | 'goal_count'
  | 'goal_period'
  | 'achievements'
  | 'size'
  | 'show_next'
  | 'span'
  | 'display'
  | 'manual'
  | 'grp'
  | 'pinned'
  | 'hide_log'
> & { id?: string; /** Replaces the tags; when absent `grp` (one tag) is used. */ tagList?: string[] | null };

export type FieldInput = { id?: string; name: string; unit: string | null };

export type EventInput = {
  id?: string;
  tile_id: string;
  occurred_at?: string;
  tz_offset?: number;
  measures?: Measures | null;
  note?: string | null;
  /** End of a period: undefined keeps the current one, null means still running. */
  ended_at?: string | null;
};

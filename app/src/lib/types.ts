export type Polarity = 'good' | 'bad' | 'neutral';
export type DisplayMode = 'abstinence' | 'frequency';
export type GoalKind = 'max' | 'min';
export type Period = 'day' | 'week' | 'month';
/** Périodes d'affichage : celles des objectifs, plus l'année. */
export type ChartPeriod = Period | 'year';
/** Taille d'une tuile sur l'accueil. */
export type TileSize = 'small' | 'normal' | 'wide' | 'tall';

export interface SyncMeta {
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  device_id: string;
}

export interface Tracker extends SyncMeta {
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
  /** Trophées : null = selon le type de compteur, 0 = non, 1 = oui. */
  achievements?: number | null;
  /** Taille de la tuile : null = automatique (selon le type). */
  tile?: TileSize | null;
  /** Show the next planned event big on the tile (a countdown), rather than the past. */
  show_next?: number | null;
  /** Tracks periods, with a start and an end (sleep, fasting): 1. Instant events otherwise. */
  span?: number | null;
  /** What the tile shows big: null = automatic. See `domain/display.ts`. */
  display?: string | null;
  /** Entries also typed by hand (the +1 button): null or 1 = yes, 0 = no (fed by external data). */
  manual?: number | null;
  /** Free-text group (chip on the home screen), e.g. the import source. null = none. */
  grp?: string | null;
  /** Pinned on the home screen: shown as a tile while the rest becomes a compact list. 1 = yes. */
  pinned?: number | null;
  /** Hide the +1 / start-stop button on the home tile and row (the tracker page keeps it). 1 = hidden. */
  hide_log?: number | null;
}

export interface TrackerField extends SyncMeta {
  id: string;
  tracker_id: string;
  name: string;
  unit: string | null;
  sort_order: number;
}

/** Mesures d'un événement : id du champ → valeur. */
export type Measures = Record<string, number>;

/**
 * The sync stamps are optional: the lists the screens keep in memory leave them out (tens of
 * thousands of entries, and nothing on screen reads them).
 */
export interface LifeEvent extends Partial<SyncMeta> {
  id: string;
  tracker_id: string;
  occurred_at: string;
  tz_offset: number;
  measures: Measures | null;
  note: string | null;
  /** End of a period (span trackers). Null: an instant event, or a period still running. */
  ended_at?: string | null;
  /** Calendar the event comes from (JSON, see `io/ics.ts`). Null: entered in LifeLog. */
  source?: string | null;
}

/** Ligne brute telle que stockée / échangée (measures en JSON texte). */
export type Row = Record<string, string | number | null>;

export interface ChangeSet {
  tracker: Row[];
  tracker_field: Row[];
  event: Row[];
  /** Files attached to entries (rows only: contents go through the server's blob routes). Not in exports. */
  attachment?: Row[];
  /** Effacements définitifs (identifiants seulement). Absent des exports. */
  purge?: Row[];
}

export interface MergeSummary {
  inserted: number;
  updated: number;
  ignored: number;
  /** Compteurs présents dans le fichier mais supprimés ici depuis : ils restent dans la corbeille. */
  stillDeleted: number;
  byTable: Record<string, { inserted: number; updated: number; ignored: number }>;
}

export type TrackerInput = Pick<
  Tracker,
  'name' | 'icon' | 'color' | 'polarity' | 'display_mode' | 'goal_kind' | 'goal_count' | 'goal_period' | 'achievements' | 'tile' | 'show_next' | 'span' | 'display' | 'manual' | 'grp' | 'pinned' | 'hide_log'
> & { id?: string };

export type FieldInput = { id?: string; name: string; unit: string | null };

export type EventInput = {
  id?: string;
  tracker_id: string;
  occurred_at?: string;
  tz_offset?: number;
  measures?: Measures | null;
  note?: string | null;
  /** End of a period: undefined keeps the current one, null means still running. */
  ended_at?: string | null;
};

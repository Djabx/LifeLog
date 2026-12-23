import { SOURCE_TAGS } from './domain/source-tags';
import { db } from './db/client';
import { t } from './i18n/index.svelte';
import { rememberHolder } from './storage';
import type { LifeEvent, TagRow, Tile, TileField } from './types';
import { type Achievement } from './domain/achievements';
import { localOffset, type DeletedEvent, type TileDetail } from './db/store';
import { buildView, type TileView } from './domain/view';

export type { TileView };

/**
 * The data lists are `$state.raw`: they are replaced as a whole on each refresh, never edited in
 * place. A deep `$state` would wrap every entry in a reactive proxy, which costs hundreds of
 * megabytes once a few hundred thousand entries are imported (Apple Health).
 */
class AppState {
  ready = $state(false);
  error = $state('');
  persistent = $state(true);
  /** If the database could not be opened on the device: why (technical detail on top). */
  storageProblem = $state<null | { issue: 'locked' | 'unsupported' | 'error'; detail: string }>(null);
  /** Another tab has opened LifeLog and taken the database: this tab is paused. */
  displaced = $state(false);
  tiles = $state.raw<Tile[]>([]);
  archived = $state.raw<Tile[]>([]);
  /** Trash: deleted tiles, restorable. */
  deleted = $state.raw<(Tile & { event_count: number })[]>([]);
  /** Trash: events deleted one by one, restorable. */
  deletedEvents = $state.raw<DeletedEvent[]>([]);
  fields = $state.raw<TileField[]>([]);
  /** The tag rows: the place the user gave to each tag among the home chips, and the tags created with no tile. */
  tagRows = $state.raw<TagRow[]>([]);
  /**
   * What the home screen draws: one summary per tile, computed by the database worker. The
   * entries themselves stay there, so the page's memory does not grow with them.
   */
  summaries = $state.raw<Map<string, TileView>>(new Map());
  /** Goes up on every refresh: screens that load a tile's entries read it to load them again. */
  rev = $state(0);
}
export const app = new AppState();

/** Shared clock, refreshed every second. */
export const clock = $state({ now: Date.now() });
// Nothing is shown to the second: a refresh every 15 s is enough.
setInterval(() => (clock.now = Date.now()), 15_000);

/**
 * Computes a tile's view at a given instant. `ownFields`: the measures to use instead
 * of the saved ones (the tile form previews unsaved changes).
 */
export function viewOf(
  tile: Tile,
  now: number,
  ownFields?: TileField[],
  keep?: (e: LifeEvent) => boolean,
  events: readonly LifeEvent[] = [],
): TileView {
  const fields = ownFields ?? app.fields.filter((f) => f.tile_id === tile.id);
  return buildView(tile, fields, events, now, localOffset(), keep);
}

/**
 * Something read from the worker, read again after every change and whenever what `args`
 * reads changes; the last answer wins. Call it while the component is being set up.
 */
function fromWorker<A, T>(args: () => A | undefined, read: (a: A) => Promise<T>, empty: T) {
  let value = $state.raw<T>(empty);
  let loaded = $state(false);
  let ticket = 0;
  $effect(() => {
    void app.rev;
    const a = args();
    const mine = ++ticket;
    if (a === undefined) {
      value = empty;
      loaded = true;
      return;
    }
    void read(a).then((v) => {
      if (mine !== ticket) return;
      value = v;
      loaded = true;
    });
  });
  return {
    get value() {
      return value;
    },
    get loaded() {
      return loaded;
    },
  };
}

/**
 * What a tile's screen shows, computed in the worker from the tile's entries, which the page
 * never holds (ADR 0002): see `Store.tileDetail`. `hide`: origin groups switched off in the statistics.
 */
export function tileDetail(id: () => string | undefined, hide: () => string[]) {
  return fromWorker(
    () => {
      const tid = id();
      return tid ? ([tid, clock.now, hide()] as const) : undefined;
    },
    ([tid, now, h]) => db.call('tileDetail', tid, now, [...h]),
    null as TileDetail | null,
  );
}

/** The newest `limit()` past entries of a tile (the journal), read from the worker. */
export function pastEvents(id: () => string | undefined, limit: () => number, hide: () => string[] = () => []) {
  return fromWorker(
    () => {
      const tid = id();
      return tid ? ([tid, clock.now, limit(), hide()] as const) : undefined;
    },
    ([tid, now, n, h]) => db.call('pastEvents', tid, now, n, [...h]),
    [] as LifeEvent[],
  );
}

/** An entry read on its own page, with its neighbours (see `readEvent` in the worker's api). */
export function eventReading(args: () => [tileId: string, id: string, hide: string[]]) {
  return fromWorker(
    () => [...args(), clock.now] as const,
    ([tid, id, hide, now]) => db.call('readEvent', tid, id, now, [...hide]).then((r) => (r ? { ...r, id } : r)),
    undefined,
  );
}

/** The view of a tile being edited, with its saved entries read in the worker (see `Store.previewView`). */
export function previewView(draft: () => [Tile, TileField[], string | null]) {
  return fromWorker(
    () => [...draft(), clock.now] as const,
    ([d, f, id, now]) => db.call('previewView', $state.snapshot(d) as Tile, $state.snapshot(f) as TileField[], id, now),
    null as TileView | null,
  );
}

/** The tile summary of a tile (see `AppState.summaries`), or an empty view while it is being computed. */
export function tileView(tile: Tile, now: number): TileView {
  return app.summaries.get(tile.id) ?? viewOf(tile, now);
}

// ---------- toasts ----------

export interface Toast {
  id: number;
  text: string;
  icon?: string;
  action?: { label: string; run: () => void };
}
export const toasts = $state({ list: [] as Toast[] });
let toastId = 1;
/** `ms = 0` keeps the toast until its action is used. */
export function toast(text: string, opts: Omit<Toast, 'id' | 'text'> = {}, ms = 4000) {
  const id = toastId++;
  toasts.list.push({ id, text, ...opts });
  if (ms > 0) setTimeout(() => dismiss(id), ms);
}
export function dismiss(id: number) {
  toasts.list = toasts.list.filter((t) => t.id !== id);
}

// ---------- loading ----------

let unlocked: Set<string> | null = null;
let onUnlock: ((tile: Tile, a: Achievement, others: number) => void) | null = null;

export function onAchievement(fn: (tile: Tile, a: Achievement, others: number) => void) {
  onUnlock = fn;
}

/** Spots newly unlocked achievements (called after each change and every minute). */
export function checkAchievements(notify = true) {
  const current = new Set<string>();
  const fresh: [Tile, Achievement][] = [];
  for (const tr of app.tiles) {
    for (const a of app.summaries.get(tr.id)?.achievements ?? []) {
      if (!a.unlocked) continue;
      const key = `${tr.id}:${a.id}`;
      current.add(key);
      if (notify && unlocked && !unlocked.has(key)) fresh.push([tr, a]);
    }
  }
  // Union: an achievement already announced is not announced again (tile restored from the trash, event deleted then recreated).
  unlocked = new Set([...(unlocked ?? []), ...current]);
  // A single toast per tile: the last milestone reached, and the number of the others
  // (otherwise an event backdated by 20 years unlocks twenty toasts at once).
  const byTile = new Map<string, { tr: Tile; list: Achievement[] }>();
  for (const [tr, a] of fresh) {
    const entry = byTile.get(tr.id) ?? { tr, list: [] };
    entry.list.push(a);
    byTile.set(tr.id, entry);
  }
  for (const { tr, list } of byTile.values()) {
    // Milestones are in ascending order; the time-without type wins over the others.
    const best = [...list].reverse().find((a) => a.kind === 'abstinence') ?? list[list.length - 1];
    onUnlock?.(tr, best, list.length - 1);
  }
}

export async function refresh(notify = true) {
  const [tiles, all, fields, summaries, deleted, deletedEvents, tagRows] = await Promise.all([
    db.call('listTiles', false),
    db.call('listTiles', true),
    db.call('listFields'),
    db.call('summaries', Date.now()),
    db.call('listDeletedTiles'),
    db.call('listDeletedEvents'),
    db.call('tagRows'),
  ]);
  // The names and icons chosen for the sources (they sync like the rest).
  void import('./sources.svelte').then((m) => m.loadLooks()).catch(() => {});
  app.deleted = deleted;
  app.deletedEvents = deletedEvents;
  clock.now = Date.now(); // the clock only ticks every 15 s: a tile just created must already be « in the past »
  app.tiles = tiles;
  app.archived = all.filter((t) => t.archived_at);
  app.fields = fields;
  app.tagRows = tagRows;
  app.summaries = new Map(summaries.map((v) => [v.tile.id, v]));
  app.rev++;
  checkAchievements(notify);
}

/** The summaries again, for what changes with time alone (a planned event comes due, a day ends). */
export async function refreshSummaries() {
  const summaries = await db.call('summaries', Date.now());
  app.summaries = new Map(summaries.map((v) => [v.tile.id, v]));
  checkAchievements();
}

db.onDisplaced = () => (app.displaced = true);

/** Gives each tile the tags of the sources feeding it (Apple Health, Strava, Lichess). */
export async function tagSources() {
  await db.write('tagSources', Object.fromEntries(SOURCE_TAGS.map((s) => [s.kind, t(s.tag)])));
}

export async function init() {
  try {
    const info = await db.call('info');
    app.persistent = info.persistent;
    app.storageProblem = info.problem;
    if (info.persistent) rememberHolder();
    // Each data source has its tag, on every tile it feeds (done once here, then after each import).
    // The mark lists the sources tagged: a source added later is tagged once on the tiles that already hold its entries.
    const tagged = SOURCE_TAGS.map((s) => s.kind).join(',');
    if ((await db.call('getMeta', 'sources.tagged')) !== tagged) {
      await tagSources();
      await db.write('setMeta', 'sources.tagged', tagged);
    }
    await refresh();
    db.subscribe((remote) => void refresh(!remote));
    setInterval(() => void refreshSummaries(), 60_000);
    if (navigator.storage?.persist) void navigator.storage.persist();
  } catch (e) {
    app.error = e instanceof Error ? e.message : String(e);
  } finally {
    app.ready = true;
  }
}

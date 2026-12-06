import { db } from './db/client';
import { t } from './i18n/index.svelte';
import { rememberHolder } from './storage';
import type { LifeEvent, Tracker, TrackerField } from './types';
import { type Achievement } from './domain/achievements';
import { localOffset, type DeletedEvent } from './db/store';
import { buildView, type TrackerView } from './domain/view';

export type { TrackerView };

/**
 * The data lists are `$state.raw`: they are replaced as a whole on each refresh, never edited in
 * place. A deep `$state` would wrap every entry in a reactive proxy, which costs hundreds of
 * megabytes once a few hundred thousand entries are imported (Apple Health).
 */
class AppState {
  ready = $state(false);
  error = $state('');
  persistent = $state(true);
  /** Si la base n'a pas pu s'ouvrir sur l'appareil : pourquoi (détail technique en plus). */
  storageProblem = $state<null | { issue: 'locked' | 'unsupported' | 'error'; detail: string }>(null);
  /** Un autre onglet a ouvert LifeLog et a pris la base : cet onglet est en pause. */
  displaced = $state(false);
  trackers = $state.raw<Tracker[]>([]);
  archived = $state.raw<Tracker[]>([]);
  /** Corbeille : compteurs supprimés, restaurables. */
  deleted = $state.raw<(Tracker & { event_count: number })[]>([]);
  /** Corbeille : événements supprimés un par un, restaurables. */
  deletedEvents = $state.raw<DeletedEvent[]>([]);
  fields = $state.raw<TrackerField[]>([]);
  /**
   * What the home screen draws: one summary per tracker, computed by the database worker. The
   * entries themselves stay there, so the page's memory does not grow with them.
   */
  summaries = $state.raw<Map<string, TrackerView>>(new Map());
  /** Goes up on every refresh: screens that load a tracker's entries read it to load them again. */
  rev = $state(0);
}
export const app = new AppState();

/** Horloge partagée, rafraîchie chaque seconde. */
export const clock = $state({ now: Date.now() });
// Rien ne s'affiche à la seconde : un rafraîchissement toutes les 15 s suffit.
setInterval(() => (clock.now = Date.now()), 15_000);

/**
 * Calcule la vue d'un compteur à un instant donné. `ownFields`: the measures to use instead
 * of the saved ones (the tracker form previews unsaved changes).
 */
export function viewOf(tracker: Tracker, now: number, ownFields?: TrackerField[], keep?: (e: LifeEvent) => boolean, events: readonly LifeEvent[] = []): TrackerView {
  const fields = ownFields ?? app.fields.filter((f) => f.tracker_id === tracker.id);
  return buildView(tracker, fields, events, now, localOffset(), keep);
}

/**
 * The entries of one tracker, loaded from the worker and loaded again after every refresh. For
 * the screens that work on a single tracker; call it while the component is being set up.
 */
export function trackerEvents(id: () => string | undefined) {
  let events = $state.raw<LifeEvent[]>([]);
  let loaded = $state(false);
  let ticket = 0;
  let current: string | undefined;
  $effect(() => {
    void app.rev;
    const tid = id();
    if (tid !== current) loaded = false;
    current = tid;
    if (!tid) {
      events = [];
      loaded = true;
      return;
    }
    const mine = ++ticket;
    void db.call('listEvents', tid).then((list) => {
      if (mine !== ticket) return;
      events = list;
      loaded = true;
    });
  });
  return {
    get events() {
      return events;
    },
    get loaded() {
      return loaded;
    },
  };
}

/** The tile summary of a tracker (see `AppState.summaries`), or an empty view while it is being computed. */
export function summaryOf(tracker: Tracker, now: number): TrackerView {
  return app.summaries.get(tracker.id) ?? viewOf(tracker, now);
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

// ---------- chargement ----------

let unlocked: Set<string> | null = null;
let onUnlock: ((tracker: Tracker, a: Achievement, others: number) => void) | null = null;

export function onAchievement(fn: (tracker: Tracker, a: Achievement, others: number) => void) {
  onUnlock = fn;
}

/** Repère les succès nouvellement débloqués (appelé après chaque changement et chaque minute). */
export function checkAchievements(notify = true) {
  const current = new Set<string>();
  const fresh: [Tracker, Achievement][] = [];
  for (const tr of app.trackers) {
    for (const a of app.summaries.get(tr.id)?.achievements ?? []) {
      if (!a.unlocked) continue;
      const key = `${tr.id}:${a.id}`;
      current.add(key);
      if (notify && unlocked && !unlocked.has(key)) fresh.push([tr, a]);
    }
  }
  // Union : un succès déjà annoncé ne l'est pas de nouveau (compteur restauré depuis la corbeille, événement supprimé puis recréé).
  unlocked = new Set([...(unlocked ?? []), ...current]);
  // Un seul toast par compteur : le dernier palier atteint, et le nombre des autres
  // (sinon un événement antidaté de 20 ans débloque une vingtaine de toasts d'un coup).
  const byTracker = new Map<string, { tr: Tracker; list: Achievement[] }>();
  for (const [tr, a] of fresh) {
    const entry = byTracker.get(tr.id) ?? { tr, list: [] };
    entry.list.push(a);
    byTracker.set(tr.id, entry);
  }
  for (const { tr, list } of byTracker.values()) {
    // Les paliers sont dans l'ordre croissant ; la durée sans l'emporte sur les autres types.
    const best = [...list].reverse().find((a) => a.kind === 'abstinence') ?? list[list.length - 1];
    onUnlock?.(tr, best, list.length - 1);
  }
}

export async function refresh(notify = true) {
  const [trackers, all, fields, summaries, deleted, deletedEvents] = await Promise.all([
    db.call('listTrackers', false),
    db.call('listTrackers', true),
    db.call('listFields'),
    db.call('summaries', Date.now()),
    db.call('listDeletedTrackers'),
    db.call('listDeletedEvents'),
  ]);
  app.deleted = deleted;
  app.deletedEvents = deletedEvents;
  clock.now = Date.now(); // l'horloge ne tique que toutes les 15 s : un compteur tout juste créé doit déjà être « dans le passé »
  app.trackers = trackers;
  app.archived = all.filter((t) => t.archived_at);
  app.fields = fields;
  app.summaries = new Map(summaries.map((v) => [v.tracker.id, v]));
  app.rev++;
  checkAchievements(notify);
}

/** The summaries again, for what changes with time alone (a planned event comes due, a day ends). */
export async function refreshSummaries() {
  const summaries = await db.call('summaries', Date.now());
  app.summaries = new Map(summaries.map((v) => [v.tracker.id, v]));
  checkAchievements();
}

db.onDisplaced = () => (app.displaced = true);

export async function init() {
  try {
    const info = await db.call('info');
    app.persistent = info.persistent;
    app.storageProblem = info.problem;
    if (info.persistent) rememberHolder();
    // Trackers fed by Apple Health before the group existed (or reused ones) join it, once.
    if ((await db.call('getMeta', 'health.grouped')) !== '1') {
      await db.write('groupHealthTrackers', t('health.group'));
      await db.write('setMeta', 'health.grouped', '1');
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

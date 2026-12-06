import { resolveDisplay, type Display } from './domain/display';
import { db } from './db/client';
import { rememberHolder } from './storage';
import type { LifeEvent, Tracker, TrackerField } from './types';
import { computeStats, goalStatus, type GoalStatus, type TrackerStats } from './domain/stats';
import { achievements, type Achievement } from './domain/achievements';
import { localOffset, type DeletedEvent } from './db/store';
import { needsCompletion } from './domain/planned';
import { isSpan, spanStats, type SpanStats } from './domain/span';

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
  events = $state.raw<LifeEvent[]>([]);
  /** The same events grouped by tracker, so a tracker's view does not scan everyone's events. */
  byTracker = $derived.by(() => {
    const m = new Map<string, LifeEvent[]>();
    for (const e of this.events) {
      const l = m.get(e.tracker_id);
      if (l) l.push(e);
      else m.set(e.tracker_id, [e]);
    }
    return m;
  });
}
export const app = new AppState();

/** Horloge partagée, rafraîchie chaque seconde. */
export const clock = $state({ now: Date.now() });
// Rien ne s'affiche à la seconde : un rafraîchissement toutes les 15 s suffit.
setInterval(() => (clock.now = Date.now()), 15_000);

export interface TrackerView {
  tracker: Tracker;
  fields: TrackerField[];
  /** Past events only: everything that already happened (stats, charts, history). */
  events: LifeEvent[];
  /** Planned events, still in the future, soonest first. They join `events` once their time comes. */
  upcoming: LifeEvent[];
  /** Past planned events still missing their measures, oldest first. */
  todo: LifeEvent[];
  /** Span trackers: the period started and not ended yet. */
  running: LifeEvent | null;
  /** Span trackers: lengths and times of the periods. */
  span: SpanStats | null;
  stats: TrackerStats;
  goal: GoalStatus | null;
  achievements: Achievement[];
  /** What the tile shows big: the user's choice, or the automatic one. */
  display: Display;
}

/**
 * Calcule la vue d'un compteur à un instant donné. `ownFields`: the measures to use instead
 * of the saved ones (the tracker form previews unsaved changes).
 */
export function viewOf(tracker: Tracker, now: number, ownFields?: TrackerField[], keep?: (e: LifeEvent) => boolean): TrackerView {
  const events: LifeEvent[] = [];
  const upcoming: LifeEvent[] = [];
  const spans = isSpan(tracker);
  let running: LifeEvent | null = null;
  for (const e of app.byTracker.get(tracker.id) ?? []) {
    if (keep && !keep(e)) continue;
    if (Date.parse(e.occurred_at) > now) upcoming.push(e);
    // A period without an end is still running: it counts once it ends.
    else if (spans && !e.ended_at) {
      if (!running || e.occurred_at > running.occurred_at) running = e;
    } else events.push(e);
  }
  upcoming.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
  const fields = ownFields ?? app.fields.filter((f) => f.tracker_id === tracker.id);
  const todo = events.filter((e) => needsCompletion(e, fields, now)).sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
  const tz = localOffset();
  const stats = computeStats(tracker, events, now, tz);
  const goal = goalStatus(tracker, events, now, tz);
  return { tracker, fields, events, upcoming, todo, running, span: spans ? spanStats(events) : null, stats, goal, achievements: achievements(tracker, stats, goal), display: resolveDisplay(tracker, fields, events, upcoming.length > 0) };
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
export function checkAchievements(now = Date.now(), notify = true) {
  const current = new Set<string>();
  const fresh: [Tracker, Achievement][] = [];
  for (const tr of app.trackers) {
    for (const a of viewOf(tr, now).achievements) {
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

const PAGE = 4000;

/** Every event, fetched page by page (see `Store.listEventsPage`), oldest first. */
async function loadEvents(): Promise<LifeEvent[]> {
  const all: LifeEvent[] = [];
  for (let cursor: number | null = 0; cursor !== null; ) {
    const page: { events: LifeEvent[]; next: number | null } = await db.call('listEventsPage', cursor, PAGE);
    for (const e of page.events) all.push(e);
    cursor = page.next;
  }
  return all.sort((a, b) => (a.occurred_at < b.occurred_at ? -1 : a.occurred_at > b.occurred_at ? 1 : 0));
}

export async function refresh(notify = true) {
  const [trackers, all, fields, events, deleted, deletedEvents] = await Promise.all([
    db.call('listTrackers', false),
    db.call('listTrackers', true),
    db.call('listFields'),
    loadEvents(),
    db.call('listDeletedTrackers'),
    db.call('listDeletedEvents'),
  ]);
  app.deleted = deleted;
  app.deletedEvents = deletedEvents;
  clock.now = Date.now(); // l'horloge ne tique que toutes les 15 s : un compteur tout juste créé doit déjà être « dans le passé »
  app.trackers = trackers;
  app.archived = all.filter((t) => t.archived_at);
  app.fields = fields;
  app.events = events;
  checkAchievements(Date.now(), notify);
}

db.onDisplaced = () => (app.displaced = true);

export async function init() {
  try {
    const info = await db.call('info');
    app.persistent = info.persistent;
    app.storageProblem = info.problem;
    if (info.persistent) rememberHolder();
    await refresh();
    db.subscribe((remote) => void refresh(!remote));
    setInterval(() => checkAchievements(), 60_000);
    if (navigator.storage?.persist) void navigator.storage.persist();
  } catch (e) {
    app.error = e instanceof Error ? e.message : String(e);
  } finally {
    app.ready = true;
  }
}

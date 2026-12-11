/**
 * The Lichess account remembered on this device, and the reading of its games and puzzles into
 * trackers. The name, the token and the « read up to » moments stay in this browser: they are not
 * synced and not exported. The token is a personal one with the read-only `puzzle:read` scope.
 */
import { readJson, writeJson } from '@app/lib/local-json';
import { t } from '@app/lib/i18n/index.svelte';
import type { Key } from '@app/lib/i18n/fr';
import {
  fetchGames,
  fetchPuzzles,
  gameItem,
  puzzleItem,
  GAME_SLOTS,
  PUZZLE_SLOTS,
  type LichessItem,
  type NoteParts,
  type Slot,
} from './io';
import { formatDisplay } from '@app/lib/domain/display';
import type { FieldInput, Tracker, TrackerField, TrackerInput } from '@app/lib/types';

export type Kind = 'game' | 'puzzle';

export interface LichessAccount {
  username: string;
  token: string;
  /** The tracker each kind goes to (null: not made yet). */
  games: string | null;
  puzzles: string | null;
  /** Newest entry read, per kind (ms): the next reading starts there. */
  gamesSince: number | null;
  puzzlesSince: number | null;
}

const KEY = 'lifelog.lichess';
const EMPTY: LichessAccount = {
  username: '',
  token: '',
  games: null,
  puzzles: null,
  gamesSince: null,
  puzzlesSince: null,
};

export const readAccount = (): LichessAccount => ({ ...EMPTY, ...readJson<Partial<LichessAccount>>(KEY, {}) });
export const saveAccount = (a: LichessAccount) => writeJson(KEY, a);
export const forgetAccount = () => {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing remembered anyway */
  }
};

/** What the note of an entry says (« Victoire · Blitz 3+0 · Défense sicilienne · contre Magnus (2850) »). */
export function noteOf(p: NoteParts): string {
  const parts = [t(`lichess.outcome.${p.outcome}`)];
  if (p.mode) parts.push(p.mode.charAt(0).toUpperCase() + p.mode.slice(1));
  if (p.opening) parts.push(p.opening);
  if (p.opponent)
    parts.push(t('lichess.against', { name: p.opponent }) + (p.opponentRating ? ` (${p.opponentRating})` : ''));
  if (p.puzzle) parts.push(`${t('lichess.puzzle')} ${p.puzzle}`);
  if (p.themes?.length) parts.push(p.themes.join(', '));
  return parts.join(' · ');
}

/** The few things the sync needs from the database, so tests can stand in for it. */
export interface Backend {
  getTracker(id: string): Promise<Tracker | null | undefined>;
  listFields(id: string): Promise<TrackerField[]>;
  saveTracker(input: TrackerInput & { id?: string }, fields: FieldInput[]): Promise<{ id: string }>;
  importLichess(
    trackerId: string,
    items: Parameters<import('@app/lib/db/store').Store['importLichess']>[1],
  ): Promise<{ added: number; unchanged: number; skipped: number }>;
}

const SPEC = {
  game: { slots: GAME_SLOTS, name: () => t('lichess.games.name'), icon: '♟️', group: 'Lichess' },
  puzzle: { slots: PUZZLE_SLOTS, name: () => t('lichess.puzzles.name'), icon: '🧩', group: 'Lichess' },
} as const;

/** The tracker of a kind, made (with its measures, showing this month's success rate) when it is not there. */
export async function trackerFor(
  kind: Kind,
  id: string | null,
  db: Backend,
): Promise<{ id: string; fields: TrackerField[] }> {
  const spec = SPEC[kind];
  if (id) {
    const tr = await db.getTracker(id);
    if (tr && !tr.deleted_at) return { id, fields: await db.listFields(id) };
  }
  const base: TrackerInput = {
    name: spec.name(),
    icon: spec.icon,
    color: null,
    polarity: 'neutral',
    display_mode: 'frequency',
    goal_kind: null,
    goal_count: null,
    goal_period: null,
    achievements: null,
    tile: null,
    show_next: null,
    span: null,
    display: null,
    manual: 0,
    grp: spec.group,
  };
  const slotName = (s: (typeof spec.slots)[number]) => t(`lichess.slot.${kind}.${s.id}` as Key);
  const made = await db.saveTracker(
    base,
    spec.slots.map((s) => ({ name: slotName(s), unit: s.unit })),
  );
  const fields = await db.listFields(made.id);
  // The first measure is the success rate: the tile shows its average over the month.
  const display = formatDisplay({ kind: 'measure', field: fields[0].id, agg: 'avg', period: 'month' });
  await db.saveTracker(
    { ...base, grp: undefined, id: made.id, display },
    fields.map((f) => ({ id: f.id, name: f.name, unit: f.unit })),
  );
  return { id: made.id, fields };
}

export interface SyncResult {
  kind: Kind;
  read: number;
  added: number;
  unchanged: number;
  skipped: number;
}

export interface SyncOptions {
  fetch?: typeof fetch;
  onProgress?: (n: number) => void;
}

/**
 * Reads what is new since the last time and adds it. `full` ignores the « read up to » moment
 * (a first reading, or to catch up with what was erased). Updates the account (trackers made, moment read).
 */
export async function syncLichess(
  kind: Kind,
  account: LichessAccount,
  db: Backend,
  opts: SyncOptions & { full?: boolean } = {},
): Promise<{ result: SyncResult; account: LichessAccount }> {
  const last = kind === 'game' ? account.gamesSince : account.puzzlesSince;
  const since = opts.full || !last ? undefined : last;
  const own = kind === 'game' ? account.games : account.puzzles;
  const tracker = await trackerFor(kind, own, db);
  const slotField = (i: number) => tracker.fields[i]?.id;
  const slots = SPEC[kind].slots;

  let newest = last ?? 0;
  const total = { read: 0, added: 0, unchanged: 0, skipped: 0 };
  /** Maps a batch to the tracker's fields and adds it. */
  const add = async (items: LichessItem[]) => {
    const mapped = items.map((it) => {
      const measures: Record<string, number> = {};
      slots.forEach((s, i) => {
        const v = it.slots[s.id as Slot];
        const f = slotField(i);
        if (v !== undefined && f) measures[f] = v;
      });
      return {
        id: it.id,
        lichess: it.lichess,
        uid: it.uid,
        user: it.user,
        start: it.start,
        tz_offset: it.tz_offset,
        measures: Object.keys(measures).length ? measures : null,
        note: noteOf(it.note),
      };
    });
    const done = await db.importLichess(tracker.id, mapped);
    total.read += items.length;
    total.added += done.added;
    total.unchanged += done.unchanged;
    total.skipped += done.skipped;
    opts.onProgress?.(total.read);
  };
  if (kind === 'game') {
    await fetchGames(
      account.username,
      async (games) => {
        const items: LichessItem[] = [];
        for (const g of games) {
          newest = Math.max(newest, g.createdAt ?? 0);
          const it = await gameItem(tracker.id, g, account.username);
          if (it) items.push(it);
        }
        await add(items);
      },
      { since, fetch: opts.fetch, token: account.token || null },
    );
  } else {
    await fetchPuzzles(
      account.token,
      async (acts) => {
        const items: LichessItem[] = [];
        for (const a of acts) {
          newest = Math.max(newest, a.date ?? 0);
          const it = await puzzleItem(tracker.id, a, account.username);
          if (it) items.push(it);
        }
        await add(items);
      },
      { since, fetch: opts.fetch },
    );
  }
  // Go back a day next time: a game that was still being played when it was read has its result by then.
  const next = newest ? newest - 86_400_000 : null;
  const updated: LichessAccount =
    kind === 'game'
      ? { ...account, games: tracker.id, gamesSince: next }
      : { ...account, puzzles: tracker.id, puzzlesSince: next };
  return { result: { kind, ...total }, account: updated };
}

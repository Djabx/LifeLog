/**
 * The Lichess account remembered on this device, and the reading of its games and puzzles into
 * tiles. The name, the token and the « read up to » moments stay in this browser: they are not
 * synced and not exported. The token is a personal one with the read-only `puzzle:read` scope.
 */
import { readJson, writeJson } from '@app/lib/local-json';
import { t } from '@app/lib/i18n/index.svelte';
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
import { MANIFESTS } from '@app/lib/connectors/manifest';
import { fieldFactor } from '@app/lib/domain/units';
import { MERGED_KEY, readMerged } from './merged';
import { makeTile, streamByKey } from '@app/lib/connectors/streams';
import type { FieldInput, Tile, TileField, TileInput } from '@app/lib/types';

export type Kind = 'game' | 'puzzle';

export interface LichessAccount {
  username: string;
  token: string;
  /** The tile made for each kind (null: not made yet). Once merged into another one, its events go to that one. */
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
  getMeta(key: string): Promise<string | null>;
  getTile(id: string): Promise<Tile | null | undefined>;
  listFields(id: string): Promise<TileField[]>;
  saveTile(input: TileInput & { id?: string }, fields: FieldInput[]): Promise<{ id: string }>;
  importLichess(
    tileId: string,
    items: Parameters<typeof import('./import').importLichess>[2],
  ): Promise<{ added: number; unchanged: number; skipped: number }>;
}

/** The measures of each kind, in the order of its stream's `fields` in the manifest. */
const SPEC = { game: { slots: GAME_SLOTS }, puzzle: { slots: PUZZLE_SLOTS } } as const;

/**
 * Where the events of a tile go now: itself, or the tile it was merged into (which may have been merged too), with
 * the field that takes each measure, in the order of the first tile's fields. Null when there is no such tile left.
 */
export async function followTile(
  id: string,
  db: Pick<Backend, 'getTile' | 'getMeta' | 'listFields'>,
): Promise<{ id: string; fields: (TileField | undefined)[] } | null> {
  const merged = readMerged(await db.getMeta(MERGED_KEY));
  const seen = new Set<string>();
  /** The fields the measures went to, once a merge was followed. */
  let ids: (string | null)[] | null = null;
  while (!seen.has(id)) {
    seen.add(id);
    const tile = await db.getTile(id);
    if (tile && !tile.deleted_at) {
      const fields = await db.listFields(id);
      return { id, fields: ids ? ids.map((f) => fields.find((x) => x.id === f)) : fields };
    }
    const next = merged[id];
    if (!next) return null;
    ids = ids ? ids.map((f) => (f && next.fields[next.from.indexOf(f)]) || null) : next.fields;
    id = next.tile;
  }
  return null;
}

/**
 * The tile of a kind, made (with its measures, showing this month's success rate) when it is not there.
 * `own` is the one the account remembers: a merge can be undone, and its events then go back to it.
 */
export async function tileFor(
  kind: Kind,
  own: string | null,
  db: Backend,
): Promise<{ id: string; own: string; fields: (TileField | undefined)[] }> {
  const there = own ? await followTile(own, db) : null;
  if (own && there) return { ...there, own };
  // What it holds (name, measures, what the tile shows) is the manifest's stream.
  const made = await makeTile(streamByKey(MANIFESTS.lichess, kind === 'game' ? 'games' : 'puzzles')!, db);
  return { ...made, own: made.id };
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
 * (a first reading, or to catch up with what was erased). Updates the account (tiles made, moment read).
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
  // Ids are made from the account's own tile, wherever the events go: what was trashed or erased before a merge
  // is still known by them.
  const tile = await tileFor(kind, own, db);
  const slots = SPEC[kind].slots;

  let newest = last ?? 0;
  const total = { read: 0, added: 0, unchanged: 0, skipped: 0 };
  /** Maps a batch to the tile's fields and adds it. */
  const add = async (items: LichessItem[]) => {
    const mapped = items.map((it) => {
      const measures: Record<string, number> = {};
      slots.forEach((s, i) => {
        const v = it.slots[s.id as Slot];
        const f = tile.fields[i];
        // The tile it was merged into may count in another unit (hours for minutes), or hold something else there.
        const k = f ? fieldFactor(s.unit, f.unit) : null;
        if (v !== undefined && f && k !== null) measures[f.id] = Math.round(v * k * 1e6) / 1e6;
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
    const done = await db.importLichess(tile.id, mapped);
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
          const it = await gameItem(tile.own, g, account.username);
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
          const it = await puzzleItem(tile.own, a, account.username);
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
      ? { ...account, games: tile.own, gamesSince: next }
      : { ...account, puzzles: tile.own, puzzlesSince: next };
  return { result: { kind, ...total }, account: updated };
}

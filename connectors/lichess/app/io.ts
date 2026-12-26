/**
 * Lichess games and puzzles as entries. Everything runs in the browser (Lichess answers cross-origin
 * requests), so it works in standalone mode too. An entry's id comes from the game's id (or the
 * puzzle and the moment it was played), so reading the same history again adds nothing.
 */
import { nameUuid } from '@app/lib/db/ids';

export const LICHESS = 'https://lichess.org';

/** What is kept in `event.source` for an entry read from Lichess. */
export interface LichessSource {
  lichess: 'game' | 'puzzle';
  /** Game id, or `<puzzle id>@<time played>`. */
  uid: string;
  /** Account name the entry was read for. */
  user?: string;
}

export function readLichessSource(raw: string | null | undefined): LichessSource | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    return s && typeof s === 'object' && (s.lichess === 'game' || s.lichess === 'puzzle') && typeof s.uid === 'string'
      ? (s as LichessSource)
      : null;
  } catch {
    return null;
  }
}

/** Slots of the measures, in the order of the tile's fields (the first one drives the success rate). */
export const GAME_SLOTS = [
  { id: 'win', unit: '%' },
  { id: 'rating', unit: null },
  { id: 'accuracy', unit: '%' },
  { id: 'minutes', unit: 'min' },
] as const;
export const PUZZLE_SLOTS = [
  { id: 'win', unit: '%' },
  { id: 'rating', unit: null },
] as const;
export type Slot = 'win' | 'rating' | 'accuracy' | 'minutes';

/** An entry ready for the store. `measures` is keyed by slot; the caller maps slots to field ids. */
export interface LichessItem {
  id: string;
  lichess: 'game' | 'puzzle';
  uid: string;
  user: string;
  start: string;
  tz_offset: number;
  slots: Partial<Record<Slot, number>>;
  /** What the note says, as parts the caller turns into text. */
  note: NoteParts;
}

export interface NoteParts {
  outcome: 'win' | 'draw' | 'loss' | 'solved' | 'failed' | 'unknown';
  /** "Blitz 3+0" or "Chess960". */
  mode?: string;
  opening?: string;
  opponent?: string;
  opponentRating?: number;
  puzzle?: string;
  themes?: string[];
}

export function lichessEventId(tileId: string, kind: 'game' | 'puzzle', uid: string): Promise<string> {
  return nameUuid('lifelog-lichess', tileId, kind, uid);
}

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const offsetOf = (ms: number) => -new Date(ms).getTimezoneOffset();

interface GamePlayer {
  user?: { name?: string; id?: string };
  aiLevel?: number;
  rating?: number;
  ratingDiff?: number;
  analysis?: { accuracy?: number };
}
export interface LichessGame {
  id: string;
  rated?: boolean;
  variant?: string;
  speed?: string;
  perf?: string;
  createdAt: number;
  lastMoveAt?: number;
  status?: string;
  winner?: 'white' | 'black';
  players?: { white?: GamePlayer; black?: GamePlayer };
  opening?: { name?: string };
  clock?: { initial: number; increment: number };
}

/** "blitz 3+2", "chess960": the speed and the clock, or the variant when it is not standard. */
function modeOf(g: LichessGame): string {
  const clock = g.clock ? ` ${round(g.clock.initial / 60, 2)}+${g.clock.increment}` : '';
  const kind = g.variant && g.variant !== 'standard' ? g.variant : (g.speed ?? g.perf ?? '');
  return `${kind}${clock}`.trim();
}

/** The entry of a game, from `username`'s side. Null when the user played neither side. */
export async function gameItem(tileId: string, g: LichessGame, username: string): Promise<LichessItem | null> {
  const me = username.toLowerCase();
  const side = (['white', 'black'] as const).find((c) => g.players?.[c]?.user?.id === me);
  if (!side || !g.createdAt) return null;
  const other = g.players![side === 'white' ? 'black' : 'white'];
  const mine = g.players![side]!;
  const outcome = g.winner
    ? g.winner === side
      ? 'win'
      : 'loss'
    : g.status === 'started' || g.status === 'created'
      ? 'unknown'
      : 'draw';
  // A game still running has no result yet: it is read later.
  if (outcome === 'unknown') return null;
  const slots: LichessItem['slots'] = { win: outcome === 'win' ? 100 : outcome === 'draw' ? 50 : 0 };
  if (typeof mine.ratingDiff === 'number') slots.rating = mine.ratingDiff;
  if (typeof mine.analysis?.accuracy === 'number') slots.accuracy = round(mine.analysis.accuracy);
  if (g.lastMoveAt && g.lastMoveAt > g.createdAt) slots.minutes = round((g.lastMoveAt - g.createdAt) / 60000);
  return {
    id: await lichessEventId(tileId, 'game', g.id),
    lichess: 'game',
    uid: g.id,
    user: username,
    start: new Date(g.createdAt).toISOString(),
    tz_offset: offsetOf(g.createdAt),
    slots,
    note: {
      outcome,
      mode: modeOf(g),
      opening: g.opening?.name,
      opponent: other?.user?.name ?? (other?.aiLevel ? `Stockfish ${other.aiLevel}` : undefined),
      opponentRating: other?.rating,
    },
  };
}

export interface PuzzleActivity {
  date: number;
  win: boolean;
  puzzle: { id: string; rating?: number; themes?: string[] };
}

export async function puzzleItem(tileId: string, a: PuzzleActivity, username: string): Promise<LichessItem | null> {
  if (!a?.puzzle?.id || !a.date) return null;
  const uid = `${a.puzzle.id}@${a.date}`;
  const slots: LichessItem['slots'] = { win: a.win ? 100 : 0 };
  if (typeof a.puzzle.rating === 'number') slots.rating = a.puzzle.rating;
  return {
    id: await lichessEventId(tileId, 'puzzle', uid),
    lichess: 'puzzle',
    uid,
    user: username,
    start: new Date(a.date).toISOString(),
    tz_offset: offsetOf(a.date),
    slots,
    note: { outcome: a.win ? 'solved' : 'failed', puzzle: a.puzzle.id, themes: a.puzzle.themes?.slice(0, 3) },
  };
}

/** Lines of newline-delimited JSON, a broken or empty one skipped. */
export function parseNdjson<T>(text: string): T[] {
  const out: T[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      /* a line cut by a dropped connection */
    }
  }
  return out;
}

export class LichessError extends Error {
  constructor(
    public code: 'user' | 'token' | 'rate' | 'network' | 'http',
    public status = 0,
  ) {
    super(code);
  }
}

type Fetch = typeof fetch;

/**
 * Lines handed over at once. The network cuts where it wants, often after one line, and each batch reads the tile
 * once. Lichess sends 20 to 60 games per second: a batch every few seconds.
 */
export const BATCH = 100;

/** Reads the lines as they arrive and hands them over in batches of `BATCH`, so nothing needs to be held whole. */
async function stream<T>(
  url: string,
  token: string | null,
  f: Fetch,
  onBatch: (batch: T[]) => Promise<void> | void,
): Promise<number> {
  let res: Response;
  try {
    res = await f(url, {
      headers: { Accept: 'application/x-ndjson', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
  } catch {
    throw new LichessError('network');
  }
  if (res.status === 404) throw new LichessError('user', 404);
  if (res.status === 401 || res.status === 403) throw new LichessError('token', res.status);
  if (res.status === 429) throw new LichessError('rate', 429);
  if (!res.ok) throw new LichessError('http', res.status);
  let n = 0;
  let waiting: T[] = [];
  /** Hands over the full batches; `all`: the last, shorter one too. */
  const give = async (lines: T[], all = false) => {
    waiting = waiting.concat(lines);
    while (waiting.length >= BATCH || (all && waiting.length)) {
      const batch = waiting.slice(0, BATCH);
      waiting = waiting.slice(BATCH);
      n += batch.length;
      await onBatch(batch);
    }
  };
  if (!res.body) {
    await give(parseNdjson<T>(await res.text()), true);
    return n;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch {
      // What arrived before the cut is kept.
      await give([], true);
      throw new LichessError('network');
    }
    rest += decoder.decode(chunk.value, { stream: !chunk.done });
    const cut = rest.lastIndexOf('\n');
    if (cut >= 0) {
      const lines = rest.slice(0, cut);
      rest = rest.slice(cut + 1);
      await give(parseNdjson<T>(lines));
    }
    if (chunk.done) break;
  }
  await give(parseNdjson<T>(rest), true);
  return n;
}

/** The games of a user, newest first, handed to `onBatch` as they arrive. `since` (ms) reads only what is newer. A token also brings private games. Resolves with how many were read. */
export function fetchGames(
  username: string,
  onBatch: (games: LichessGame[]) => Promise<void> | void,
  opts: { since?: number; token?: string | null; fetch?: Fetch } = {},
): Promise<number> {
  const q = new URLSearchParams({ opening: 'true', accuracy: 'true', moves: 'false', clocks: 'false', evals: 'false' });
  if (opts.since) q.set('since', String(opts.since));
  return stream<LichessGame>(
    `${LICHESS}/api/games/user/${encodeURIComponent(username)}?${q}`,
    opts.token ?? null,
    opts.fetch ?? fetch,
    onBatch,
  );
}

/** The puzzles the token's owner played, newest first, in batches. Needs a token with the `puzzle:read` scope. */
export function fetchPuzzles(
  token: string,
  onBatch: (puzzles: PuzzleActivity[]) => Promise<void> | void,
  opts: { since?: number; fetch?: Fetch } = {},
): Promise<number> {
  const q = new URLSearchParams();
  if (opts.since) q.set('since', String(opts.since));
  return stream<PuzzleActivity>(`${LICHESS}/api/puzzle/activity?${q}`, token, opts.fetch ?? fetch, onBatch);
}

/** The page where a personal token with the right scope is created. */
export const PUZZLE_TOKEN_PAGE = `${LICHESS}/account/oauth/token/create?scopes[]=puzzle:read&description=LifeLog`;

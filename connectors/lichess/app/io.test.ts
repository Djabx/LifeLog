import { describe, expect, it, vi } from 'vitest';
import {
  BATCH,
  fetchGames as fetchGamesBatched,
  fetchPuzzles as fetchPuzzlesBatched,
  gameItem,
  LichessError,
  lichessEventId,
  parseNdjson,
  puzzleItem,
  readLichessSource,
  type LichessGame,
} from './io';
import { originOf } from '@app/lib/origin';

const game = (over: Partial<LichessGame> = {}): LichessGame => ({
  id: 'abc12345',
  speed: 'blitz',
  variant: 'standard',
  createdAt: Date.parse('2026-12-01T10:00:00Z'),
  lastMoveAt: Date.parse('2026-12-01T10:07:30Z'),
  status: 'mate',
  winner: 'white',
  clock: { initial: 180, increment: 2 },
  opening: { name: 'Sicilian Defense' },
  players: {
    white: { user: { name: 'Alex', id: 'alex' }, rating: 1500, ratingDiff: 6, analysis: { accuracy: 91.26 } },
    black: { user: { name: 'Magnus', id: 'magnus' }, rating: 2850, ratingDiff: -6 },
  },
  ...over,
});

describe('gameItem', () => {
  it('reads a win from the white side, with rating change, accuracy and length', async () => {
    const it = await gameItem('t1', game(), 'Alex');
    expect(it).toMatchObject({
      lichess: 'game',
      uid: 'abc12345',
      start: '2026-12-01T10:00:00.000Z',
      slots: { win: 100, rating: 6, accuracy: 91.3, minutes: 7.5 },
    });
    expect(it!.note).toMatchObject({
      outcome: 'win',
      mode: 'blitz 3+2',
      opening: 'Sicilian Defense',
      opponent: 'Magnus',
      opponentRating: 2850,
    });
    expect(it!.id).toBe(await lichessEventId('t1', 'game', 'abc12345'));
  });

  it('reads a loss from the black side, and a draw as half', async () => {
    expect((await gameItem('t', game(), 'magnus'))!.slots.win).toBe(0);
    expect((await gameItem('t', game({ winner: undefined, status: 'draw' }), 'alex'))!.slots.win).toBe(50);
  });

  it('skips a game the user did not play, one still running, and names a computer opponent', async () => {
    expect(await gameItem('t', game(), 'someone')).toBeNull();
    expect(await gameItem('t', game({ winner: undefined, status: 'started' }), 'alex')).toBeNull();
    const ai = game({ players: { white: { user: { name: 'Alex', id: 'alex' } }, black: { aiLevel: 4 } } });
    expect((await gameItem('t', ai, 'alex'))!.note.opponent).toBe('Stockfish 4');
  });

  it('names a variant instead of the speed', async () => {
    expect((await gameItem('t', game({ variant: 'chess960', clock: undefined }), 'alex'))!.note.mode).toBe('chess960');
  });

  it('gives the same id for the same game and another one per tile', async () => {
    const a = await gameItem('t1', game(), 'alex');
    expect((await gameItem('t1', game(), 'alex'))!.id).toBe(a!.id);
    expect((await gameItem('t2', game(), 'alex'))!.id).not.toBe(a!.id);
  });
});

describe('puzzleItem', () => {
  it('reads a solved and a failed puzzle, one entry per attempt', async () => {
    const a = await puzzleItem(
      't',
      { date: 1_700_000_000_000, win: true, puzzle: { id: 'p1', rating: 1700, themes: ['fork', 'pin', 'mate', 'x'] } },
      'alex',
    );
    expect(a).toMatchObject({ lichess: 'puzzle', uid: 'p1@1700000000000', slots: { win: 100, rating: 1700 } });
    expect(a!.note).toMatchObject({ outcome: 'solved', puzzle: 'p1', themes: ['fork', 'pin', 'mate'] });
    const b = await puzzleItem('t', { date: 1_700_000_100_000, win: false, puzzle: { id: 'p1' } }, 'alex');
    expect(b!.slots).toEqual({ win: 0 });
    expect(b!.id).not.toBe(a!.id);
    expect(await puzzleItem('t', { date: 0, win: true, puzzle: { id: 'p' } }, 'a')).toBeNull();
  });
});

describe('source and origin', () => {
  it('is recognised in an entry, and not in other sources', () => {
    const src = JSON.stringify({ lichess: 'game', uid: 'x', user: 'alex' });
    expect(readLichessSource(src)).toMatchObject({ uid: 'x' });
    expect(readLichessSource('{"lichess":"other","uid":"x"}')).toBeNull();
    expect(readLichessSource('nope')).toBeNull();
    expect(readLichessSource(null)).toBeNull();
    expect(originOf({ source: src }, (k) => k)).toMatchObject({ key: 'lichess', icon: '♟️' });
  });
});

describe('parseNdjson', () => {
  it('skips blank and broken lines', () => {
    expect(parseNdjson('{"a":1}\n\n{"a":\n{"a":3}\n')).toEqual([{ a: 1 }, { a: 3 }]);
  });
});

type Opts = { since?: number; token?: string | null; fetch?: typeof fetch };
async function fetchGames(name: string, opts: Opts & { onProgress?: (n: number) => void } = {}) {
  const out: LichessGame[] = [];
  await fetchGamesBatched(
    name,
    (b) => {
      out.push(...b);
      opts.onProgress?.(out.length);
    },
    opts,
  );
  return out;
}
async function fetchPuzzles(token: string, opts: Opts = {}) {
  const out: unknown[] = [];
  await fetchPuzzlesBatched(
    token,
    (b) => {
      out.push(...b);
    },
    opts,
  );
  return out;
}

function reply(body: string, status = 200, stream = true): Response {
  if (!stream) return { ok: status < 300, status, body: null, text: async () => body } as unknown as Response;
  const enc = new TextEncoder();
  // Cut in the middle of a line, to check the pieces are put back together.
  const cut = Math.floor(body.length / 2);
  const parts = [enc.encode(body.slice(0, cut)), enc.encode(body.slice(cut))];
  return new Response(
    new ReadableStream({
      start(c) {
        parts.forEach((p) => c.enqueue(p));
        c.close();
      },
    }),
    { status },
  );
}

describe('fetchGames / fetchPuzzles', () => {
  it('hands the lines over in batches, and counts them', async () => {
    const f = async () => reply(`${JSON.stringify(game({ id: 'a' }))}\n${JSON.stringify(game({ id: 'b' }))}\n`);
    const sizes: number[] = [];
    const n = await fetchGamesBatched(
      'alex',
      (b) => {
        sizes.push(b.length);
      },
      { fetch: f as never },
    );
    expect(n).toBe(2);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(2);
  });

  it('groups lines in batches of a fixed size, however the network cuts them', async () => {
    const lines = Array.from({ length: 2 * BATCH + 5 }, (_, i) => `${JSON.stringify({ id: `g${i}` })}\n`);
    const stream = (parts: string[], fail = false) =>
      new Response(
        new ReadableStream({
          pull(c) {
            const part = parts.shift();
            if (part) c.enqueue(new TextEncoder().encode(part));
            else if (fail) c.error(new Error('reset'));
            else c.close();
          },
        }),
      );
    const read = async (res: Response) => {
      const batches: string[][] = [];
      const done = fetchGamesBatched('alex', (b) => void batches.push(b.map((g) => g.id)), {
        fetch: (async () => res) as never,
      });
      return { done, batches };
    };
    // One line at a time, then everything at once.
    for (const parts of [[...lines], [lines.join('')]]) {
      const { done, batches } = await read(stream(parts));
      expect(await done).toBe(lines.length);
      expect(batches.map((b) => b.length)).toEqual([BATCH, BATCH, 5]);
      expect(batches.flat()).toEqual(lines.map((l) => JSON.parse(l).id));
    }
    // What came before a cut is handed over all the same.
    const { done, batches } = await read(stream(lines.slice(0, 3), true));
    await expect(done).rejects.toMatchObject({ code: 'network' });
    expect(batches).toEqual([['g0', 'g1', 'g2']]);
  });

  it('streams ndjson cut anywhere, and asks for what it needs', async () => {
    const f = vi.fn(async () => reply(`${JSON.stringify(game({ id: 'a' }))}\n${JSON.stringify(game({ id: 'b' }))}\n`));
    const seen: number[] = [];
    const games = await fetchGames('Al ex', {
      since: 5000,
      token: 'tok',
      fetch: f as never,
      onProgress: (n) => seen.push(n),
    });
    expect(games.map((g) => g.id)).toEqual(['a', 'b']);
    expect(seen.at(-1)).toBe(2);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/api/games/user/Al%20ex?');
    expect(url).toContain('since=5000');
    expect(url).toContain('moves=false');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('sends no Authorization header without a token, and reads a body that cannot be streamed', async () => {
    const f = vi.fn(async () => reply('{"id":"a"}\n{"id":"b"}', 200, false));
    expect(await fetchGames('alex', { fetch: f as never })).toHaveLength(2);
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[1].headers).not.toHaveProperty('Authorization');
  });

  it('reads the puzzle activity with the token', async () => {
    const f = vi.fn(async () => reply('{"date":1,"win":true,"puzzle":{"id":"p"}}\n'));
    const out = await fetchPuzzles('tok', { fetch: f as never });
    expect(out).toHaveLength(1);
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[0]).toContain('/api/puzzle/activity');
  });

  it.each([
    [404, 'user'],
    [401, 'token'],
    [403, 'token'],
    [429, 'rate'],
    [500, 'http'],
  ])('maps a %i answer to %s', async (status, code) => {
    await expect(fetchGames('alex', { fetch: (async () => reply('', status, false)) as never })).rejects.toMatchObject({
      code,
    });
  });

  it('says so when Lichess cannot be reached, or the stream breaks', async () => {
    await expect(
      fetchGames('alex', {
        fetch: (async () => {
          throw new TypeError('offline');
        }) as never,
      }),
    ).rejects.toBeInstanceOf(LichessError);
    const broken = new Response(
      new ReadableStream({
        pull() {
          throw new Error('reset');
        },
      }),
    );
    await expect(fetchGames('alex', { fetch: (async () => broken) as never })).rejects.toMatchObject({
      code: 'network',
    });
  });
});

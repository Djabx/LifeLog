import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '@app/lib/db/store';
import { memorySql } from '@app/test/sqlite';
import { forgetAccount, noteOf, readAccount, saveAccount, syncLichess, type Backend } from './account';
import { importLichess } from './import';
import { parseDisplay } from '@app/lib/domain/display';

const game = (id: string, createdAt: number, winner: 'white' | 'black' | undefined) => ({
  id,
  speed: 'rapid',
  variant: 'standard',
  createdAt,
  lastMoveAt: createdAt + 600_000,
  status: winner ? 'mate' : 'draw',
  winner,
  players: { white: { user: { name: 'Alex', id: 'alex' }, ratingDiff: 3 }, black: { user: { name: 'B', id: 'b' } } },
});
const body = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const fetchOf = (rows: unknown[]) => vi.fn(async () => new Response(body(rows)));

async function setup() {
  const store = new Store(await memorySql());
  const db: Backend = {
    getTile: async (id) => store.getTile(id),
    listFields: async (id) => store.listFields(id),
    saveTile: async (input, fields) => store.saveTile(input as never, fields),
    importLichess: async (id, items) => importLichess(store, id, items),
  };
  return { store, db };
}
const acct = { username: 'alex', token: '', games: null, puzzles: null, gamesSince: null, puzzlesSince: null };
const D = Date.parse('2026-12-01T10:00:00Z');

describe('account on this device', () => {
  beforeEach(() => localStorage.clear());
  it('is remembered, and forgotten', () => {
    expect(readAccount().username).toBe('');
    saveAccount({ ...acct, token: 'secret' });
    expect(readAccount()).toMatchObject({ username: 'alex', token: 'secret', games: null });
    forgetAccount();
    expect(readAccount().token).toBe('');
  });
});

describe('noteOf', () => {
  it('lists the parts that are there', () => {
    expect(
      noteOf({ outcome: 'win', mode: 'blitz 3+0', opening: 'Sicilian', opponent: 'Magnus', opponentRating: 2850 }),
    ).toBe('Win · Blitz 3+0 · Sicilian · against Magnus (2850)');
    expect(noteOf({ outcome: 'failed', puzzle: 'p1', themes: ['fork', 'pin'] })).toBe('Failed · Puzzle p1 · fork, pin');
  });
});

describe('syncLichess', () => {
  it('makes the tile with a month win rate on its first measure, and adds the games', async () => {
    const { store, db } = await setup();
    const f = fetchOf([
      game('g1', D, 'white'),
      game('g2', D + 3_600_000, 'black'),
      game('g3', D + 7_200_000, undefined),
    ]);
    const { result, account } = await syncLichess('game', acct, db, { fetch: f as never });
    expect(result).toMatchObject({ kind: 'game', read: 3, added: 3 });
    const tile = store.getTile(account.games!)!;
    const fields = store.listFields(tile.id);
    expect(fields.map((x) => x.name)).toEqual(['Win', 'Rating change', 'Accuracy', 'Length']);
    expect(parseDisplay(tile.display)).toEqual({
      kind: 'measure',
      field: fields[0].id,
      agg: 'avg',
      period: 'month',
    });
    expect(tile.manual).toBe(0);
    const events = store.listEvents(tile.id);
    expect(events.map((e) => e.measures![fields[0].id]).sort((a, b) => a - b)).toEqual([0, 50, 100]);
    expect(events.find((e) => e.measures![fields[1].id] === 3)).toBeTruthy();
    expect(account.gamesSince).toBe(D + 7_200_000 - 86_400_000);
  });

  it('adds nothing the second time, and reads only what is new', async () => {
    const { store, db } = await setup();
    const rows = [game('g1', D, 'white')];
    const first = await syncLichess('game', acct, db, { fetch: fetchOf(rows) as never });
    const f = fetchOf(rows);
    const second = await syncLichess('game', first.account, db, { fetch: f as never });
    expect(second.result).toMatchObject({ added: 0, unchanged: 1 });
    expect(store.listEvents(first.account.games!)).toHaveLength(1);
    expect((f.mock.calls[0] as unknown as [string])[0]).toContain('since=');
    const full = fetchOf(rows);
    await syncLichess('game', first.account, db, { fetch: full as never, full: true });
    expect((full.mock.calls[0] as unknown as [string])[0]).not.toContain('since=');
  });

  it('leaves alone an entry sent to the trash, and makes the tile again when it was deleted', async () => {
    const { store, db } = await setup();
    const rows = [game('g1', D, 'white')];
    const first = await syncLichess('game', acct, db, { fetch: fetchOf(rows) as never });
    store.deleteEvent(store.listEvents(first.account.games!)[0].id);
    expect((await syncLichess('game', first.account, db, { fetch: fetchOf(rows) as never })).result).toMatchObject({
      added: 0,
      skipped: 1,
    });
    store.deleteTile(first.account.games!);
    const again = await syncLichess('game', first.account, db, { fetch: fetchOf(rows) as never });
    expect(again.account.games).not.toBe(first.account.games);
    expect(again.result.added).toBe(1);
  });

  it('reads puzzles with the token into their own tile', async () => {
    const { store, db } = await setup();
    const f = fetchOf([
      { date: D, win: true, puzzle: { id: 'p1', rating: 1800 } },
      { date: D + 1000, win: false, puzzle: { id: 'p2', rating: 1900 } },
    ]);
    const { result, account } = await syncLichess('puzzle', { ...acct, token: 'tok' }, db, { fetch: f as never });
    expect(result).toMatchObject({ kind: 'puzzle', added: 2 });
    expect(store.listFields(account.puzzles!).map((x) => x.name)).toEqual(['Success', 'Puzzle rating']);
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toMatchObject({
      Authorization: 'Bearer tok',
    });
    expect(account.puzzlesSince).toBe(D + 1000 - 86_400_000);
  });
});

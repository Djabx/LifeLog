import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '@app/lib/db/store';
import { memorySql } from '@app/test/sqlite';
import { forgetAccount, noteOf, readAccount, saveAccount, syncLichess, type Backend } from './account';
import { importLichess } from './import';
import { blankTile } from '@app/lib/connectors/streams';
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
    getMeta: async (key) => store.getMeta(key),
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

  it('leaves out a value that the field at its place cannot hold', async () => {
    const { store, db } = await setup();
    const rows = [game('g1', D, 'white'), game('g2', D + 3_600_000, 'black')];
    const first = await syncLichess('game', acct, db, { fetch: fetchOf(rows.slice(0, 1)) as never });
    const own = store.listTiles().find((t) => t.id === first.account.games)!;
    const fields = store.listFields(own.id).map((f) => ({ ...f, unit: f.name === 'Win' ? 'km' : f.unit }));
    store.saveTile(own, fields);
    await syncLichess('game', first.account, db, { fetch: fetchOf(rows) as never });
    const [last] = store.listEvents(own.id);
    expect(last.measures).not.toHaveProperty(fields[0].id);
    expect(last.measures).toHaveProperty(fields[3].id);
  });

  it('goes on in the tile its own was merged into, and comes back when the merge is undone', async () => {
    const { store, db } = await setup();
    const rows = [game('g1', D, 'white'), game('g2', D + 3_600_000, 'black')];
    const read = async (account: typeof acct, n: number) =>
      (await syncLichess('game', account, db, { fetch: fetchOf(rows.slice(0, n)) as never })) as {
        result: { added: number };
        account: typeof acct;
      };
    const { account } = await read(acct, 1);
    const own = account.games as unknown as string;
    const [win, , , length] = store.listFields(own);
    const board = (name: string) => {
      const id = store.saveTile({ ...blankTile(name, '🎲') }, [
        { name: 'Players', unit: null },
        { name: 'Time', unit: 'h' },
        { name: 'Rate', unit: '%' },
      ]).id;
      return { id, fields: store.listFields(id).map((f) => f.id) };
    };
    const [a, b] = [board('Games'), board('All games')];
    // Two merges in a row: the measures follow their fields, whatever their place, and convert to their unit.
    store.mergeTiles(a.id, [{ id: own, fields: { [win.id]: a.fields[2], [length.id]: a.fields[1] } }]);
    const { undo } = store.mergeTiles(b.id, [
      { id: a.id, fields: { [a.fields[0]]: null, [a.fields[1]]: b.fields[1], [a.fields[2]]: b.fields[2] } },
    ]);
    const tiles = store.listTiles().length;
    const after = await read(account, 2);
    expect(after.result.added).toBe(1);
    expect(store.listTiles()).toHaveLength(tiles);
    const [last] = store.listEvents(b.id);
    expect(last.measures).toMatchObject({ [b.fields[1]]: expect.closeTo(1 / 6, 5), [b.fields[2]]: 0 });
    expect(last.measures).not.toHaveProperty(b.fields[0]);

    store.undoMerge(undo);
    rows.push(game('g3', D + 7_200_000, 'white'));
    await read(after.account, 3);
    expect(store.listEvents(a.id).map((e) => e.occurred_at)).toContain(new Date(D + 7_200_000).toISOString());
  });

  it('leaves out, after a merge, what was trashed or erased for good before it', async () => {
    const { store, db } = await setup();
    const rows = [game('g1', D, 'white'), game('g2', D + 1000, 'white'), game('g3', D + 2000, 'white')];
    const read = (account: typeof acct) =>
      syncLichess('game', account, db, { fetch: fetchOf(rows) as never, full: true });
    const { account } = await read(acct);
    const [one, two] = store.listEvents(account.games!);
    store.deleteEvent(one.id);
    store.deleteEvent(two.id);
    store.purgeEvent(two.id);
    const kept = store.saveTile(blankTile('Games', '🎲')).id;
    store.mergeTiles(kept, [{ id: account.games!, fields: {} }]);
    expect((await read(account as typeof acct)).result).toMatchObject({ added: 0, unchanged: 1, skipped: 2 });
    expect(store.listEvents(kept)).toHaveLength(1);
  });

  it('makes a new tile when the one it was merged into is gone, or when the merge was undone', async () => {
    const { store, db } = await setup();
    const read = (account: typeof acct) =>
      syncLichess('game', account, db, { fetch: fetchOf([game('g1', D, 'white')]) as never });
    const { account } = await read(acct);
    const kept = store.saveTile(blankTile('Games', '🎲')).id;
    const { undo } = store.mergeTiles(kept, [{ id: account.games!, fields: {} }]);
    store.undoMerge(undo);
    store.deleteTile(account.games!);
    const again = (await read(account as typeof acct)).account;
    expect([account.games, kept]).not.toContain(again.games);
    store.mergeTiles(kept, [{ id: again.games!, fields: {} }]);
    store.deleteTile(kept);
    expect([again.games, kept]).not.toContain((await read(again as typeof acct)).account.games);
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

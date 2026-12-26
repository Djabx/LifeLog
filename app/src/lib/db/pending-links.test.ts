import { describe, expect, it } from 'vitest';
import { memorySql } from '../../test/sqlite';
import { blankTile } from '../connectors/streams';
import { pendingLinks } from './pending-links';
import { Store } from './store';
import { moveLateEvents } from './tile-merge';

async function synced(...names: string[]) {
  const s = new Store(await memorySql());
  s.setMeta('sync_state', '{}');
  return { s, ids: names.map((n) => s.saveTile(blankTile(n, '🏃')).id) };
}
const into = (s: Store, target: string, ...sources: string[]) =>
  s.mergeTiles(
    target,
    sources.map((id) => ({ id, fields: {} })),
  ).undo;

describe('pendingLinks', () => {
  it('notes a merge, and forgets it when it is undone', async () => {
    const { s, ids } = await synced('a', 'b', 'c');
    const undo = into(s, ids[0], ids[1], ids[2]);
    expect(pendingLinks(s)).toEqual([{ id: undo.links, target: ids[0], sources: [ids[1], ids[2]] }]);
    s.undoMerge(undo);
    expect(pendingLinks(s)).toEqual([]);
  });

  it('notes nothing on a device that never synced', async () => {
    const s = new Store(await memorySql());
    const [a, b] = ['a', 'b'].map((n) => s.saveTile(blankTile(n, '🏃')).id);
    expect(into(s, a, b).links).toBeNull();
    expect(s.getMeta('pending_links')).toBeNull();
  });

  it('follows a kept tile that was merged in its turn', async () => {
    const { s, ids } = await synced('a', 'b', 'c');
    const [a, b, c] = ids;
    into(s, b, a);
    const second = into(s, c, b);
    expect(pendingLinks(s).map((p) => [p.target, p.sources])).toEqual([
      [c, [a]],
      [c, [b]],
    ]);
    s.undoMerge(second);
    expect(pendingLinks(s).map((p) => [p.target, p.sources])).toEqual([[b, [a]]]);
  });

  it('waits while the kept tile is in the trash', async () => {
    const { s, ids } = await synced('a', 'b');
    into(s, ids[0], ids[1]);
    s.deleteTile(ids[0]);
    expect(pendingLinks(s)).toEqual([]);
    s.restoreTile(ids[0]);
    expect(pendingLinks(s)).toHaveLength(1);
  });

  it('leaves out a tile brought back from the trash', async () => {
    const { s, ids } = await synced('a', 'b', 'c');
    into(s, ids[0], ids[1], ids[2]);
    s.restoreTile(ids[1]);
    expect(pendingLinks(s)[0].sources).toEqual([ids[2]]);
    s.restoreTile(ids[2]);
    expect(pendingLinks(s)).toEqual([]);
    expect(s.getMeta('pending_links')).toBe('[]');
  });
});

describe('moveLateEvents', () => {
  it('maps the measures as the merge did, through every merge of a chain', async () => {
    const s = new Store(await memorySql());
    s.setMeta('sync_state', '{}');
    const make = (name: string, unit: string) => {
      const t = s.saveTile(blankTile(name, '🏃'), [{ name: 'Distance', unit }]).id;
      return { t, f: s.listFields(t)[0].id };
    };
    const [a, b, c] = [make('a', 'm'), make('b', 'km'), make('c', 'km')];
    s.mergeTiles(b.t, [{ id: a.t, fields: { [a.f]: b.f } }]);
    s.mergeTiles(c.t, [{ id: b.t, fields: { [b.f]: c.f } }]);
    const e = s.saveEvent({ tile_id: c.t, occurred_at: '2026-12-01T08:00:00.000Z' });
    s.sql.run('UPDATE event SET tile_id = ?, measures = ? WHERE id = ?', [a.t, JSON.stringify({ [a.f]: 2500 }), e.id]);
    expect(Object.keys(moveLateEvents(s))).toHaveLength(2);
    expect(s.listEvents(c.t).map((x) => x.measures)).toEqual([{ [c.f]: 2.5 }]);
    expect(moveLateEvents(s)).toEqual({});
  });

  it('goes nowhere when the kept tile is in the trash or erased for good', async () => {
    const { s, ids } = await synced('a', 'b', 'c');
    into(s, ids[0], ids[1]);
    const e = s.saveEvent({ tile_id: ids[2] });
    s.sql.run('UPDATE event SET tile_id = ? WHERE id = ?', [ids[1], e.id]);
    s.deleteTile(ids[0]);
    expect(moveLateEvents(s)).toEqual({});
    s.purgeTile(ids[0]);
    expect(moveLateEvents(s)).toEqual({});
  });

  it('leaves the events of a tile brought back from the trash', async () => {
    const { s, ids } = await synced('a', 'b');
    into(s, ids[0], ids[1]);
    s.restoreTile(ids[1]);
    s.saveEvent({ tile_id: ids[1] });
    expect(moveLateEvents(s)).toEqual({});
    expect(s.listEvents(ids[1])).toHaveLength(1);
  });
});

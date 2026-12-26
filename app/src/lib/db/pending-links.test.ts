import { describe, expect, it } from 'vitest';
import { memorySql } from '../../test/sqlite';
import { blankTile } from '../connectors/streams';
import { pendingLinks } from './pending-links';
import { Store } from './store';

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

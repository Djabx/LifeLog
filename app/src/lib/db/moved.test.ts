import { describe, expect, it, vi } from 'vitest';
import { memorySql } from '../../test/sqlite';
import { blankTile } from '../connectors/streams';
import { finderBySource } from './moved';
import { Store } from './store';

async function filled(sources: (string | null)[]) {
  const s = new Store(await memorySql());
  const tile = s.saveTile(blankTile('Chess', '♟️'));
  sources.forEach((source, i) => {
    const e = s.saveEvent({ tile_id: tile.id });
    s.sql.run('UPDATE event SET source = ?, note = ? WHERE id = ?', [source, `n${i}`, e.id]);
  });
  return { s, tile };
}
const src = (uid: string, lichess = 'game') => JSON.stringify({ lichess, uid });

describe('finderBySource', () => {
  it('finds an event by its connector value and uid, among sources of every kind', async () => {
    const { s, tile } = await filled([
      src('a'),
      src('a', 'puzzle'),
      JSON.stringify({ trace: 'x', uid: 'b' }),
      'text',
      null,
    ]);
    const find = finderBySource(s, tile.id, '$.lichess', ['a', 'b']);
    expect(find('game', 'a')?.note).toBe('n0');
    expect(find('puzzle', 'a')?.note).toBe('n1');
    // Another connector's event with the same uid is not taken.
    expect(find('game', 'b')).toBeUndefined();
  });

  it('reads the tile once, and keeps only what the batch names', async () => {
    const { s, tile } = await filled(Array.from({ length: 50 }, (_, i) => src(`g${i}`)));
    const all = vi.spyOn(s.sql, 'all');
    const find = finderBySource(s, tile.id, '$.lichess', ['g1', 'g2', 'new']);
    expect(all).not.toHaveBeenCalled();
    expect(find('game', 'new')).toBeUndefined();
    expect(all.mock.results[0].value).toHaveLength(2);
    expect(find('game', 'new')).toBeUndefined();
    expect(all).toHaveBeenCalledTimes(1);
    expect(find('game', 'g2')?.note).toBe('n2');
  });
});

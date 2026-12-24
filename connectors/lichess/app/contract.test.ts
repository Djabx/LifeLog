import { contract } from '@app/test/contract';
import { gameItem, puzzleItem } from './io';
import { noteOf } from './account';

const game = (id: string, createdAt: number) => ({
  id,
  speed: 'rapid',
  variant: 'standard',
  createdAt,
  lastMoveAt: createdAt + 600_000,
  status: 'mate',
  winner: 'white' as const,
  players: { white: { user: { name: 'Alex', id: 'alex' } }, black: { user: { name: 'B', id: 'b' } } },
});
const D = Date.parse('2026-12-01T10:00:00Z');

contract({
  id: 'lichess',
  fields: [{ name: 'Win', unit: '%' }],
  async read(store, tileId, more) {
    const [field] = store.listFields(tileId);
    const items = [
      await gameItem(tileId, game('g1', D), 'alex'),
      await gameItem(tileId, game('g2', D + 3_600_000), 'alex'),
      await puzzleItem(tileId, { date: D + 7_200_000, win: true, puzzle: { id: 'p1' } }, 'alex'),
      more ? await gameItem(tileId, game('g3', D + 9_000_000), 'alex') : null,
    ].filter((i) => i !== null);
    store.importFrom(
      'lichess',
      tileId,
      items.map((i) => ({ ...i, measures: { [field.id]: i.slots.win }, note: noteOf(i.note) })),
    );
  },
});

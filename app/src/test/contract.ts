/**
 * The rules every connector the app reads or imports on its own follows (ADR 0066): the same list as the server's
 * `server/tests/common/contract.rs`. A connector calls `contract` in `connectors/<id>/app/contract.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { Store } from '../lib/db/store';
import type { FieldInput } from '../lib/types';
import { memorySql } from './sqlite';

export interface Subject {
  /** Connector id, as in its manifest. */
  id: string;
  /** The measures of the tile it fills. */
  fields: FieldInput[];
  /**
   * Brings the connector's events into a tile, the way the app does: two events or more, always the same, and one
   * more when `more` is true.
   */
  read(store: Store, tileId: string, more: boolean): Promise<void>;
}

export function contract(subject: Subject): void {
  const start = async () => {
    const sql = await memorySql();
    const store = new Store(sql);
    const tile = (name: string) =>
      store.saveTile(
        {
          name,
          icon: null,
          color: null,
          polarity: 'neutral',
          display_mode: 'frequency',
          goal_kind: null,
          goal_count: null,
          goal_period: null,
        },
        subject.fields,
      );
    const a = tile('A');
    await subject.read(store, a.id, false);
    const first = store.listEvents(a.id);
    expect(first.length).toBeGreaterThanOrEqual(2);
    /** Every row, with its stamps, by event id. */
    const rows = () =>
      new Map(sql.all<{ id: string }>('SELECT * FROM event ORDER BY id').map((r) => [r.id, r] as const));
    /** Reads again with one more thing, which must be the only new event: a reading that does nothing cannot pass. */
    const again = async (tileId: string) => {
      const before = rows();
      await subject.read(store, tileId, true);
      const added = [...rows().values()].filter((r) => !before.has(r.id));
      expect(added).toHaveLength(1);
      expect(added[0]).toMatchObject({ tile_id: tileId, deleted_at: null });
    };
    return { sql, store, tile, a, first, rows, again };
  };

  describe(`common rules: ${subject.id}`, () => {
    it('events say where they come from', async () => {
      const { sql } = await start();
      expect(sql.all('SELECT DISTINCT source_kind FROM event')).toEqual([{ source_kind: subject.id }]);
    });

    it('reading again changes nothing', async () => {
      const { a, rows, again } = await start();
      const before = rows();
      await again(a.id);
      for (const [id, row] of before) expect(rows().get(id)).toEqual(row);
    });

    it('an edited note stays', async () => {
      const { store, a, first, again } = await start();
      store.saveEvent({ ...first[0], note: 'Mine' });
      await again(a.id);
      expect(store.getEvent(first[0].id)?.note).toBe('Mine');
    });

    it('a trashed event stays in the trash', async () => {
      const { store, a, first, again } = await start();
      store.deleteEvent(first[0].id);
      await again(a.id);
      expect(store.getEvent(first[0].id)?.deleted_at).toBeTruthy();
    });

    it('an erased event does not come back', async () => {
      const { store, a, first, rows, again } = await start();
      store.deleteEvent(first[0].id);
      store.purgeEvent(first[0].id);
      await again(a.id);
      expect(rows().has(first[0].id)).toBe(false);
    });

    for (const erased of [false, true])
      it(`events follow a merged tile${erased ? ', erased since' : ''}`, async () => {
        const { store, tile, a, first, again } = await start();
        store.saveEvent({ ...first[0], note: 'Mine' });
        const b = tile('B');
        const to = store.listFields(b.id);
        store.mergeTiles(b.id, [
          { id: a.id, fields: Object.fromEntries(store.listFields(a.id).map((f, i) => [f.id, to[i].id])) },
        ]);
        if (erased) store.purgeTile(a.id);
        store.deleteEvent(first[1].id);
        await again(b.id);
        expect(store.listEvents(b.id)).toHaveLength(first.length);
        expect(store.getEvent(first[0].id)).toMatchObject({ tile_id: b.id, note: 'Mine' });
        expect(store.getEvent(first[1].id)?.deleted_at).toBeTruthy();
      });
  });
}

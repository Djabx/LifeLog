import { describe, expect, it } from 'vitest';
import SYNC from '../../../../docs/sync-columns.json';
import {
  ADDED_COLUMNS,
  ATTACHMENT_COLUMNS,
  COLUMNS,
  PURGE_COLUMNS,
  SOURCE_LOOK_COLUMNS,
  SYNC_TABLES,
  TAG_ORDER_COLUMNS,
} from './schema';
import { Store } from './store';
import { memorySql } from '../../test/sqlite';

/**
 * One list of synced columns (ADR 0003): `docs/sync-columns.json` is generated from the server
 * migrations by `docs/model-sql.py`; the server checks it against its own lists, and this test
 * against the app's. A column added on one side only fails here instead of vanishing in the sync.
 */
const sorted = (a: readonly string[]) => [...a].sort();

describe('synced columns', () => {
  it('are the same in the app as in the server migrations', () => {
    for (const t of SYNC_TABLES) expect(sorted(COLUMNS[t]), t).toEqual(sorted(SYNC[t]));
    expect(sorted(ATTACHMENT_COLUMNS)).toEqual(sorted(SYNC.attachment));
    expect(sorted(SOURCE_LOOK_COLUMNS)).toEqual(sorted(SYNC.source_look));
    expect(sorted(TAG_ORDER_COLUMNS)).toEqual(sorted(SYNC.tag_order));
    expect(sorted(PURGE_COLUMNS)).toEqual(sorted(SYNC.purge));
    for (const { table, column } of ADDED_COLUMNS) expect(COLUMNS[table], `${table}.${column}`).toContain(column);
  });

  it('are all in the local tables, new or upgraded', async () => {
    const sql = await memorySql();
    new Store(sql);
    for (const t of [...SYNC_TABLES, 'attachment', 'source_look', 'tag_order', 'purge'] as const) {
      const local = sql.all<{ name: string }>(`PRAGMA table_info(${t})`).map((c) => c.name);
      for (const c of SYNC[t]) expect(local, `${t}.${c}`).toContain(c);
    }
  });
});

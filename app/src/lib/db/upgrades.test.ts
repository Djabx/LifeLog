import { describe, expect, it } from 'vitest';
import { Store } from './store';
import { UPGRADES, upgrade, type Upgrade } from './upgrades';
import { memorySql } from '../../test/sqlite';

const version = (sql: Awaited<ReturnType<typeof memorySql>>) =>
  Number(sql.all<{ user_version: number }>('PRAGMA user_version')[0].user_version);

describe('local upgrades (ADR 0009)', () => {
  it('numbers the steps 1, 2, 3… and a new store is at the last one', async () => {
    expect(UPGRADES.map((u) => u.version)).toEqual(UPGRADES.map((_, i) => i + 1));
    const sql = await memorySql();
    new Store(sql);
    expect(version(sql)).toBe(UPGRADES.length);
    // Opening it again runs nothing.
    expect(upgrade(sql)).toBe(0);
  });

  it('rebuilds a purge table made before attachments and lifts, keeping its rows', async () => {
    const sql = await memorySql();
    sql.exec(`CREATE TABLE purge (id TEXT PRIMARY KEY, tbl TEXT NOT NULL CHECK (tbl IN ('tile','tile_field','event')),
      updated_at TEXT NOT NULL, device_id TEXT NOT NULL)`);
    sql.run("INSERT INTO purge VALUES ('e1', 'event', 'h', 'd')");
    new Store(sql);
    const def = sql.all<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name = 'purge'")[0].sql;
    expect(def).toContain("'attachment'");
    expect(sql.all('SELECT id, tbl, lifted FROM purge')).toEqual([{ id: 'e1', tbl: 'event', lifted: 0 }]);
  });

  it('runs only the steps after the stored version, in order, and stops at a failing one', async () => {
    const sql = await memorySql();
    const seen: number[] = [];
    const step = (v: number, fail = false): Upgrade => ({
      version: v,
      name: `step ${v}`,
      run: (s) => {
        s.exec(`CREATE TABLE t${v} (x)`);
        if (fail) throw new Error('boom');
        seen.push(v);
      },
    });
    expect(upgrade(sql, [step(2), step(1)])).toBe(2);
    expect(seen).toEqual([1, 2]);
    expect(upgrade(sql, [step(1), step(2), step(3)])).toBe(1);
    expect(() => upgrade(sql, [step(4, true)])).toThrow('boom');
    // The failed step left nothing behind and the version did not move.
    expect(version(sql)).toBe(3);
    expect(sql.all("SELECT name FROM sqlite_master WHERE name = 't4'")).toEqual([]);
  });
});

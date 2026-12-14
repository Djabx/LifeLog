/**
 * Versioned upgrades of the local database (ADR 0009), for what adding a column cannot do: a
 * table rebuilt, a backfill, a rename, an index. Each step runs once, in order, and
 * `PRAGMA user_version` remembers the last one done. A step must also be harmless on a database
 * that never needed it (a new one, or one older than this list, which starts at 0).
 *
 * Columns that are only added stay in `ADDED_COLUMNS` (`schema.ts`). The rename of the tables
 * made before tiles were called tiles runs before the schema is created, in `export-read.ts`.
 */
import { PURGE_SCHEMA } from './schema';
import type { Sql } from './sql';

export interface Upgrade {
  version: number;
  /** What it does, for the reader. */
  name: string;
  run: (sql: Sql) => void;
}

const columnsOf = (sql: Sql, table: string) =>
  sql.all<{ name: string }>(`PRAGMA table_info(${table})`).map((c) => c.name);

export const UPGRADES: Upgrade[] = [
  {
    version: 1,
    name: 'purge accepts attachments: a table made before them is rebuilt',
    run(sql) {
      const [def] = sql.all<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'purge'");
      if (!def || def.sql.includes("'attachment'")) return;
      sql.exec('ALTER TABLE purge RENAME TO purge_old');
      sql.exec(PURGE_SCHEMA);
      sql.exec(
        'INSERT INTO purge (id, tbl, updated_at, device_id) SELECT id, tbl, updated_at, device_id FROM purge_old',
      );
      sql.exec('DROP TABLE purge_old');
    },
  },
  {
    version: 2,
    name: 'purge.lifted: an erasure can be lifted',
    run(sql) {
      if (!columnsOf(sql, 'purge').includes('lifted'))
        sql.exec('ALTER TABLE purge ADD COLUMN lifted INTEGER NOT NULL DEFAULT 0');
    },
  },
];

/** Runs the steps this database has not had yet, each with its version, and returns how many ran. */
export function upgrade(sql: Sql, steps: Upgrade[] = UPGRADES): number {
  const [row] = sql.all<{ user_version: number }>('PRAGMA user_version');
  const at = Number(row?.user_version ?? 0);
  let ran = 0;
  for (const step of [...steps].sort((a, b) => a.version - b.version)) {
    if (step.version <= at) continue;
    sql.exec('BEGIN');
    try {
      step.run(sql);
      sql.exec(`PRAGMA user_version = ${Math.trunc(step.version)}`);
      sql.exec('COMMIT');
    } catch (e) {
      sql.exec('ROLLBACK');
      throw e;
    }
    ran++;
  }
  return ran;
}

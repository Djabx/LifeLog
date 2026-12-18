import { describe, expect, it } from 'vitest';
import { Store, readJsonExport, readSqliteExport } from './store';
import { SqliteSql } from './sql';
import { memorySql, sqlite3 } from '../../test/sqlite';

async function newStore() {
  return new Store(await memorySql());
}

/** A store with a tag no tile holds, a tag order and two source looks (ADR 0041). */
async function withSettings() {
  const a = await newStore();
  a.createTag('Vide');
  a.createTag('Sport');
  a.setTagOrder(['sport', 'vide']);
  a.setSourceLook('strava', 'Sorties', '🚵');
  a.setSourceLook('hand', null, '✏️');
  return a;
}

const places = (s: Store) =>
  s
    .tagRows()
    .filter((r) => !r.deleted)
    .map((r) => [r.id, r.name, r.position]);
const looks = (s: Store) => s.sourceLooks().sort((x, y) => x.id.localeCompare(y.id));

describe('settings in exports', () => {
  it('survive a SQLite export and an import into a fresh store', async () => {
    const a = await withSettings();
    const file = await memorySql();
    a.writeExport(file);
    const b = await newStore();
    b.merge(readSqliteExport(SqliteSql.fromBytes(await sqlite3(), file.serialize())));
    expect(places(b)).toEqual(places(a));
    expect(places(b)).toEqual([
      ['sport', 'sport', 0],
      ['vide', 'vide', 1],
    ]);
    expect(looks(b)).toEqual(looks(a));
    expect(looks(b)).toHaveLength(2);
  });

  it('survive a JSON export and an import into a fresh store', async () => {
    const a = await withSettings();
    const b = await newStore();
    b.merge(readJsonExport(JSON.parse(JSON.stringify(a.exportJson()))));
    expect(places(b)).toEqual(places(a));
    expect(looks(b)).toEqual(looks(a));
  });

  it('are merged by last writer, so importing twice changes nothing', async () => {
    const a = await withSettings();
    const json = JSON.parse(JSON.stringify(a.exportJson()));
    const b = await newStore();
    b.merge(readJsonExport(json));
    const again = b.merge(readJsonExport(json));
    expect(again.inserted + again.updated).toBe(0);
    // A newer name on the importing device is not overwritten by the file.
    b.setSourceLook('strava', 'Plus récent', null);
    b.merge(readJsonExport(json));
    expect(looks(b).find((l) => l.id === 'strava')?.name).toBe('Plus récent');
  });

  it('are left out of a partial export, which holds only the chosen tiles', async () => {
    const a = await withSettings();
    const file = await memorySql();
    a.writeExport(file, []);
    expect(file.all('SELECT * FROM source_look')).toEqual([]);
    expect(file.all('SELECT * FROM tag_order')).toEqual([]);
    const json = a.exportJson([]);
    expect(json.source_looks).toEqual([]);
    expect(json.tag_orders).toEqual([]);
  });

  it('are absent from older files, which still import', async () => {
    const stamp = { created_at: 'x', updated_at: 'x', deleted_at: null, device_id: 'd' };
    const json = readJsonExport({
      format: 'lifelog',
      schema_version: 2,
      exported_at: 'x',
      tiles: [{ id: 't', name: 'Run', ...stamp }],
      tile_fields: [],
      events: [],
    });
    expect(json.source_look).toEqual([]);
    expect(json.tag_order).toEqual([]);

    // Before ADR 0041 a file held the names of sources only in its readable layer, with no stamp.
    const old = await memorySql();
    old.exec(`CREATE TABLE tile (id TEXT, name TEXT);
      CREATE TABLE event (id TEXT, tile_id TEXT, occurred_at TEXT);
      CREATE TABLE source_look (id TEXT PRIMARY KEY, name TEXT, icon TEXT);
      INSERT INTO source_look VALUES ('health', 'Santé', '❤️');`);
    const read = readSqliteExport(SqliteSql.fromBytes(await sqlite3(), old.serialize()));
    expect(read.source_look).toEqual([]);
    expect(read.tag_order).toEqual([]);
  });
});

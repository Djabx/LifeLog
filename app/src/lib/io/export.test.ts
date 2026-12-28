import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportBackup } from './backup';
import { readZipEntries } from './zip';
import { rawApi, resetDb } from '../../test/db';
import { db } from '../db/client';
import { SqliteSql } from '../db/sql';
import { sqlite3 } from '../../test/sqlite';
import { exportAs, EXPORT_FORMATS } from './export';
import * as dl from './download';
import * as attach from '../attach';
import { answer, confirmState } from '../confirm.svelte';

const base = {
  icon: null,
  color: null,
  polarity: 'neutral',
  display_mode: 'frequency',
  goal_kind: null,
  goal_count: null,
  goal_period: null,
} as const;

beforeEach(async () => {
  await resetDb();
});

async function arrange() {
  const api = await rawApi();
  const run = await api.saveTile({ ...base, name: 'Run' }, [{ name: 'km', unit: 'km' }] as never);
  const smoke = await api.saveTile({ ...base, name: 'Smoke' }, []);
  const kept = await api.saveEvent({ tile_id: run.id });
  const gone = await api.saveEvent({ tile_id: run.id });
  await api.saveEvent({ tile_id: smoke.id });
  await api.addAttachment(kept.id, { name: 'a.gpx', mime: 'application/gpx+xml', bytes: new Uint8Array([1]) });
  await api.addAttachment((await api.saveEvent({ tile_id: smoke.id })).id, {
    name: 'b.gpx',
    mime: 'application/gpx+xml',
    bytes: new Uint8Array([2]),
  });
  await api.deleteEvent(gone.id);
  return { api, run, smoke };
}

describe('partial export', () => {
  it('keeps only the chosen tiles, in every format', async () => {
    const { run } = await arrange();
    const json = (await db.call('exportJson', [run.id])) as unknown as {
      tiles: { id: string }[];
      events: unknown[];
    };
    expect(json.tiles.map((t) => t.id)).toEqual([run.id]);
    expect(json.events).toHaveLength(1); // the deleted entry is not there
    const file = SqliteSql.fromBytes(
      await sqlite3(),
      new Uint8Array((await db.call('exportSqlite', [run.id])) as Uint8Array),
    );
    expect(file.all('SELECT id FROM tile')).toHaveLength(1);
    expect(file.all('SELECT id FROM event')).toHaveLength(1);
    file.close();
    const csv = (await db.call('exportCsv', [run.id])) as string;
    expect(csv).toContain('Run');
    expect(csv).not.toContain('Smoke');
  });

  it('leaves out a trashed tile and its files, and zips only the chosen files', async () => {
    const { api, run, smoke } = await arrange();
    const entries = await readZipEntries(await exportBackup([run.id]));
    expect(entries.filter((e) => e.name.startsWith('files/'))).toHaveLength(1);
    await api.deleteTiles([run.id]);
    const json = (await db.call('exportJson', [run.id])) as { tiles: unknown[]; events: unknown[] };
    expect(json.tiles).toEqual([]);
    expect(json.events).toEqual([]);
    expect(((await db.call('exportJson', [smoke.id])) as { tiles: unknown[] }).tiles).toHaveLength(1);
  });

  it('tells how many distinct files are in the archive so far', async () => {
    await arrange();
    const seen: [number, number][] = [];
    await exportBackup(
      undefined,
      async () => 'cancel',
      (done, total) => seen.push([done, total]),
    );
    expect(seen).toEqual([
      [0, 2],
      [1, 2],
      [2, 2],
    ]);
  });

  it('keeps full exports unchanged', async () => {
    await arrange();
    expect(((await db.call('exportJson')) as { tiles: unknown[] }).tiles).toHaveLength(2);
  });

  it('downloads under the chosen format', async () => {
    const { run } = await arrange();
    const spy = vi.spyOn(dl, 'download').mockImplementation(() => {});
    for (const k of ['zip', 'sqlite', 'json', 'csv'] as const) await exportAs(k, [run.id]);
    expect(spy.mock.calls.map((c) => c[1].split('.').slice(1).join('.'))).toEqual([
      'lifelog.zip',
      'lifelog.sqlite',
      'json',
      'csv',
    ]);
    spy.mockRestore();
  });
});

describe('readable layer of a SQLite export', () => {
  async function build(pick?: (run: { id: string }) => string[]) {
    const api = await resetDb();
    const run = await api.saveTile({ ...base, name: 'Run', tagList: ['Sport', 'Health'] }, [
      { name: 'Distance', unit: 'km' },
      { name: 'Shoes', unit: null },
    ] as never);
    const [km, shoes] = api.listFields(run.id);
    const other = await api.saveTile({ ...base, name: 'Smoke' }, []);
    const a = await api.saveEvent({
      tile_id: run.id,
      occurred_at: '2026-12-01T08:00:00.000Z',
      tz_offset: 60,
      ended_at: '2026-12-01T08:45:00.000Z',
      measures: { [km.id]: 7.5, [shoes.id]: 'Blue' } as never,
    });
    const gone = await api.saveEvent({ tile_id: run.id, measures: { [km.id]: 99 } });
    await api.saveEvent({ tile_id: other.id });
    await api.addAttachment(a.id, { name: 'a.gpx', mime: 'application/gpx+xml', bytes: new Uint8Array([1]) });
    await api.addAttachment(gone.id, { name: 'b.gpx', mime: 'application/gpx+xml', bytes: new Uint8Array([2]) });
    await api.deleteEvent(gone.id);
    await api.setSourceLook('health', 'Santé', '❤️');
    const bytes = new Uint8Array((await db.call('exportSqlite', pick?.(run))) as Uint8Array);
    return { run, a, file: SqliteSql.fromBytes(await sqlite3(), bytes) };
  }

  it('lists tags, one row per measure, attachments and source looks', async () => {
    const { run, a, file } = await build();
    expect(file.all('SELECT tag FROM tile_tag WHERE tile_id = ? ORDER BY position', [run.id])).toEqual([
      { tag: 'Sport' },
      { tag: 'Health' },
    ]);
    expect(file.all('SELECT field, unit, value, text FROM event_measure ORDER BY field')).toEqual([
      { field: 'Distance', unit: 'km', value: 7.5, text: null },
      { field: 'Shoes', unit: null, value: null, text: 'Blue' },
    ]);
    expect(file.all('SELECT event_id, name FROM attachment')).toEqual([{ event_id: a.id, name: 'a.gpx' }]);
    expect(file.all('SELECT id, name, icon FROM source_look')).toEqual([{ id: 'health', name: 'Santé', icon: '❤️' }]);
    file.close();
  });

  it('reads an entry with its tile, local time and duration', async () => {
    const { a, file } = await build();
    expect(file.all('SELECT tile, local_time, duration_min FROM v_event WHERE id = ?', [a.id])).toEqual([
      { tile: 'Run', local_time: '2026-12-01T09:00:00', duration_min: 45 },
    ]);
    expect(file.all('SELECT count(*) AS n FROM v_event')).toEqual([{ n: 2 }]); // the deleted entry is not there
    file.close();
  });

  it('leaves source looks out of a partial export, and still imports back', async () => {
    const part = await build((run) => [run.id]);
    const run = part.run;
    expect(part.file.all('SELECT * FROM source_look')).toEqual([]);
    expect(part.file.all('SELECT count(*) AS n FROM v_event')).toEqual([{ n: 1 }]);
    expect(part.file.all('SELECT * FROM v_event WHERE tile_id != ?', [run.id])).toEqual([]);
    part.file.close();
    // The extra tables are ignored on the way back: the data comes back whole.
    const full = (await db.call('exportSqlite')) as Uint8Array;
    const api = await resetDb();
    await api.importFile(full);
    expect(
      api
        .listTiles()
        .map((t) => t.name)
        .sort(),
    ).toEqual(['Run', 'Smoke']);
    expect(api.listAllEvents()).toHaveLength(2);
  });
});

describe('export formats', () => {
  it('each has its own id, extension and type', () => {
    expect(new Set(EXPORT_FORMATS.map((f) => f.id)).size).toBe(EXPORT_FORMATS.length);
    for (const f of EXPORT_FORMATS) expect(f.extension.startsWith('.') && f.mime.includes('/')).toBe(true);
  });

  it('keeps the files of a trashed tile out of the readable layer', async () => {
    const api = await resetDb();
    const run = await api.saveTile({ ...base, name: 'Run' }, []);
    const e = await api.saveEvent({ tile_id: run.id });
    await api.addAttachment(e.id, { name: 'a.gpx', mime: 'application/gpx+xml', bytes: new Uint8Array([1]) });
    await api.deleteTiles([run.id]);
    const file = SqliteSql.fromBytes(await sqlite3(), new Uint8Array((await db.call('exportSqlite')) as Uint8Array));
    expect(file.all('SELECT * FROM attachment')).toEqual([]);
    expect(file.all('SELECT * FROM v_event')).toEqual([]);
    file.close();
  });
});

describe('a backup that would lack attached files', () => {
  /** One tile with three attachments over two contents, none of them held here: `served` says what comes. */
  async function setup(served: (name: string) => Uint8Array | 'gone' | 'away') {
    const api = await rawApi();
    const run = await api.saveTile({ ...base, name: 'Run' }, []);
    const e = await api.saveEvent({ tile_id: run.id });
    const other = await api.saveEvent({ tile_id: run.id });
    for (const [name, byte] of [
      ['a.gpx', 1],
      ['b.gpx', 1],
      ['c.gpx', 2],
    ] as const)
      await api.addAttachment(name === 'b.gpx' ? other.id : e.id, {
        name,
        mime: 'application/gpx+xml',
        bytes: new Uint8Array([byte]),
      });
    const read = vi.spyOn(attach, 'fileBytes').mockImplementation(async (a) => served(a.name));
    const download = vi.spyOn(dl, 'download').mockImplementation(() => {});
    confirmState.hosted = true;
    return { read, download };
  }

  async function question() {
    await vi.waitFor(() => expect(confirmState.current).not.toBeNull());
    return confirmState.current!;
  }

  const labels = () => confirmState.current!.choices.map((c) => c.value);

  async function files(blob: unknown) {
    return (await readZipEntries(blob as Blob)).filter((e) => e.name.startsWith('files/'));
  }

  afterEach(() => {
    answer(null);
    confirmState.hosted = false;
    vi.restoreAllMocks();
  });

  it('counts them, then reads only those again on retry', async () => {
    let online = false;
    const { read, download } = await setup((name) =>
      name === 'c.gpx' || online ? new Uint8Array([name === 'c.gpx' ? 2 : 1]) : 'away',
    );
    const done = exportAs('zip');
    expect((await question()).message).toContain('2.');
    expect(labels()).toEqual(['save', 'retry']);
    expect(read).toHaveBeenCalledTimes(2); // the shared content is read once
    online = true;
    answer('retry');
    await done;
    expect(read).toHaveBeenCalledTimes(3); // the file already there is not read again
    expect(await files(download.mock.calls[0][0])).toHaveLength(2);
    expect(confirmState.current).toBeNull();
  });

  it('exports without them when asked to, and offers no retry for lost ones', async () => {
    const { download } = await setup((name) => (name === 'c.gpx' ? new Uint8Array([2]) : 'gone'));
    const done = exportAs('zip');
    await question();
    expect(labels()).toEqual(['save']);
    answer('save');
    await done;
    expect(await files(download.mock.calls[0][0])).toHaveLength(1);
  });

  it('downloads nothing when cancelled', async () => {
    const { download } = await setup(() => 'away');
    const done = exportAs('zip');
    await question();
    answer(null);
    await done;
    expect(download).not.toHaveBeenCalled();
  });
});

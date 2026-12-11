import { beforeEach, describe, expect, it, vi } from 'vitest';
import { exportBackup } from './backup';
import { readZipEntries } from './zip';
import { rawApi, resetDb } from '../../test/db';
import { db } from '../db/client';
import { SqliteSql } from '../db/sql';
import { sqlite3 } from '../../test/sqlite';
import { exportAs, EXPORT_FORMATS } from './export';
import * as dl from './download';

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
  const run = await api.saveTracker({ ...base, name: 'Run' }, [{ name: 'km', unit: 'km' }] as never);
  const smoke = await api.saveTracker({ ...base, name: 'Smoke' }, []);
  const kept = await api.saveEvent({ tracker_id: run.id });
  const gone = await api.saveEvent({ tracker_id: run.id });
  await api.saveEvent({ tracker_id: smoke.id });
  await api.addAttachment(kept.id, { name: 'a.gpx', mime: 'application/gpx+xml', bytes: new Uint8Array([1]) });
  await api.addAttachment((await api.saveEvent({ tracker_id: smoke.id })).id, {
    name: 'b.gpx',
    mime: 'application/gpx+xml',
    bytes: new Uint8Array([2]),
  });
  await api.deleteEvent(gone.id);
  return { api, run, smoke };
}

describe('partial export', () => {
  it('keeps only the chosen trackers, in every format', async () => {
    const { run } = await arrange();
    const json = (await db.call('exportJson', [run.id])) as unknown as {
      trackers: { id: string }[];
      events: unknown[];
    };
    expect(json.trackers.map((t) => t.id)).toEqual([run.id]);
    expect(json.events).toHaveLength(1); // the deleted entry is not there
    const file = SqliteSql.fromBytes(
      await sqlite3(),
      new Uint8Array((await db.call('exportSqlite', [run.id])) as Uint8Array),
    );
    expect(file.all('SELECT id FROM tracker')).toHaveLength(1);
    expect(file.all('SELECT id FROM event')).toHaveLength(1);
    file.close();
    const csv = (await db.call('exportCsv', [run.id])) as string;
    expect(csv).toContain('Run');
    expect(csv).not.toContain('Smoke');
  });

  it('leaves out a trashed tracker and its files, and zips only the chosen files', async () => {
    const { api, run, smoke } = await arrange();
    const entries = await readZipEntries(await exportBackup([run.id]));
    expect(entries.filter((e) => e.name.startsWith('files/'))).toHaveLength(1);
    await api.deleteTrackers([run.id]);
    const json = (await db.call('exportJson', [run.id])) as { trackers: unknown[]; events: unknown[] };
    expect(json.trackers).toEqual([]);
    expect(json.events).toEqual([]);
    expect(((await db.call('exportJson', [smoke.id])) as { trackers: unknown[] }).trackers).toHaveLength(1);
  });

  it('keeps full exports unchanged', async () => {
    await arrange();
    expect(((await db.call('exportJson')) as { trackers: unknown[] }).trackers).toHaveLength(2);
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
    const run = await api.saveTracker({ ...base, name: 'Run', tagList: ['Sport', 'Health'] }, [
      { name: 'Distance', unit: 'km' },
      { name: 'Shoes', unit: null },
    ] as never);
    const [km, shoes] = api.listFields(run.id);
    const other = await api.saveTracker({ ...base, name: 'Smoke' }, []);
    const a = await api.saveEvent({
      tracker_id: run.id,
      occurred_at: '2026-12-01T08:00:00.000Z',
      tz_offset: 60,
      ended_at: '2026-12-01T08:45:00.000Z',
      measures: { [km.id]: 7.5, [shoes.id]: 'Blue' } as never,
    });
    const gone = await api.saveEvent({ tracker_id: run.id, measures: { [km.id]: 99 } });
    await api.saveEvent({ tracker_id: other.id });
    await api.addAttachment(a.id, { name: 'a.gpx', mime: 'application/gpx+xml', bytes: new Uint8Array([1]) });
    await api.addAttachment(gone.id, { name: 'b.gpx', mime: 'application/gpx+xml', bytes: new Uint8Array([2]) });
    await api.deleteEvent(gone.id);
    await api.setSourceLook('health', 'Santé', '❤️');
    const bytes = new Uint8Array((await db.call('exportSqlite', pick?.(run))) as Uint8Array);
    return { run, a, file: SqliteSql.fromBytes(await sqlite3(), bytes) };
  }

  it('lists tags, one row per measure, attachments and source looks', async () => {
    const { run, a, file } = await build();
    expect(file.all('SELECT tag FROM tracker_tag WHERE tracker_id = ? ORDER BY position', [run.id])).toEqual([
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

  it('reads an entry with its tracker, local time and duration', async () => {
    const { a, file } = await build();
    expect(file.all('SELECT tracker, local_time, duration_min FROM v_event WHERE id = ?', [a.id])).toEqual([
      { tracker: 'Run', local_time: '2026-12-01T09:00:00', duration_min: 45 },
    ]);
    expect(file.all('SELECT count(*) AS n FROM v_event')).toEqual([{ n: 2 }]); // the deleted entry is not there
    file.close();
  });

  it('leaves source looks out of a partial export, and still imports back', async () => {
    const part = await build((run) => [run.id]);
    const run = part.run;
    expect(part.file.all('SELECT * FROM source_look')).toEqual([]);
    expect(part.file.all('SELECT count(*) AS n FROM v_event')).toEqual([{ n: 1 }]);
    expect(part.file.all('SELECT * FROM v_event WHERE tracker_id != ?', [run.id])).toEqual([]);
    part.file.close();
    // The extra tables are ignored on the way back: the data comes back whole.
    const full = (await db.call('exportSqlite')) as Uint8Array;
    const api = await resetDb();
    await api.importFile(full);
    expect(
      api
        .listTrackers()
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

  it('keeps the files of a trashed tracker out of the readable layer', async () => {
    const api = await resetDb();
    const run = await api.saveTracker({ ...base, name: 'Run' }, []);
    const e = await api.saveEvent({ tracker_id: run.id });
    await api.addAttachment(e.id, { name: 'a.gpx', mime: 'application/gpx+xml', bytes: new Uint8Array([1]) });
    await api.deleteTrackers([run.id]);
    const file = SqliteSql.fromBytes(await sqlite3(), new Uint8Array((await db.call('exportSqlite')) as Uint8Array));
    expect(file.all('SELECT * FROM attachment')).toEqual([]);
    expect(file.all('SELECT * FROM v_event')).toEqual([]);
    file.close();
  });
});

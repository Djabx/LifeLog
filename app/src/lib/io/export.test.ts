import { beforeEach, describe, expect, it, vi } from 'vitest';
import { exportBackup } from './backup';
import { readZipEntries } from './zip';
import { rawApi, resetDb } from '../../test/db';
import { db } from '../db/client';
import { SqliteSql } from '../db/sql';
import { sqlite3 } from '../../test/sqlite';
import { exportAs } from './export';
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

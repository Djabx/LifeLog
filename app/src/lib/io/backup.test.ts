import { beforeEach, describe, expect, it } from 'vitest';
import { exportBackup, importBackup, isBackup } from './backup';
import { readZipEntries, ZipWriter } from './zip';
import { rawApi, resetDb } from '../../test/db';
import { db } from '../db/client';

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
  const tracker = await api.saveTracker({ ...base, name: 'Run' }, []);
  const event = await api.saveEvent({ tracker_id: tracker.id });
  const a = await api.addAttachment(event.id, {
    name: 'a.gpx',
    mime: 'application/gpx+xml',
    bytes: new Uint8Array([1, 2, 3]),
  });
  const other = await api.saveEvent({ tracker_id: tracker.id });
  const b = await api.addAttachment(other.id, {
    name: 'copy.gpx',
    mime: 'application/gpx+xml',
    bytes: new Uint8Array([1, 2, 3]),
  });
  return { api, event, a, b };
}

describe('backup archive', () => {
  it('carries the database and each distinct file once', async () => {
    await arrange();
    const entries = await readZipEntries(await exportBackup());
    expect(isBackup(entries)).toBe(true);
    expect(entries.map((e) => e.name).filter((n) => n.startsWith('files/'))).toHaveLength(1);
  });

  it('puts everything back on an empty device', async () => {
    const { event, a } = await arrange();
    const zip = await exportBackup();
    const api = await resetDb();
    expect(await api.listAttachments(event.id)).toEqual([]);
    const sum = await importBackup(zip);
    expect(sum.inserted).toBeGreaterThan(0);
    expect(sum.files).toBe(2);
    const back = await api.listAttachments(event.id);
    expect(back.map((r) => r.id)).toContain(a.id);
    expect([...(await api.readAttachment(a.id))!.bytes]).toEqual([1, 2, 3]);
    // a second import adds nothing
    expect(await importBackup(zip)).toMatchObject({ files: 0, filesSkipped: 2 });
  });

  it('skips files whose content is missing or altered', async () => {
    const { a, b } = await arrange();
    const sqlite = (await db.call('exportSqlite')) as Uint8Array;
    const w = new ZipWriter();
    w.add('lifelog.sqlite', sqlite);
    w.add('attachments.json', new TextEncoder().encode(JSON.stringify([a, b])));
    w.add(`files/${a.sha256}`, new Uint8Array([9, 9]));
    await resetDb();
    expect(await importBackup(w.finish())).toMatchObject({ files: 0, filesSkipped: 2 });
  });

  it('accepts an archive without a manifest, and refuses one without a database', async () => {
    const sqlite = (await db.call('exportSqlite')) as Uint8Array;
    const w = new ZipWriter();
    w.add('lifelog.sqlite', sqlite);
    w.add('attachments.json', new TextEncoder().encode('not json'));
    expect(await importBackup(w.finish())).toMatchObject({ files: 0, filesSkipped: 0 });
    const bare = new ZipWriter();
    bare.add('lifelog.sqlite', sqlite);
    expect(await importBackup(bare.finish())).toMatchObject({ files: 0 });
    const other = new ZipWriter();
    other.add('export.xml', new Uint8Array());
    await expect(importBackup(other.finish())).rejects.toThrow('Not a LifeLog backup');
  });
});

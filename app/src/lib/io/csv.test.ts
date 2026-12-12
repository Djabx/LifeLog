import { describe, expect, it } from 'vitest';
import { localIso, toCsv } from './csv';
import type { LifeEvent, Tile, TileField } from '../types';

const meta = { created_at: '', updated_at: '', deleted_at: null, device_id: '' };
const tile = (id: string, name: string) => ({ ...meta, id, name }) as Tile;
const field = (id: string, tile_id: string, name: string, unit: string | null) =>
  ({ ...meta, id, tile_id, name, unit, sort_order: 0 }) as TileField;
const event = (e: Partial<LifeEvent>) =>
  ({
    ...meta,
    id: 'e',
    tile_id: 'a',
    occurred_at: '2026-11-25T08:58:00.000Z',
    tz_offset: 60,
    measures: null,
    note: null,
    ...e,
  }) as LifeEvent;

describe('localIso', () => {
  it('writes the local time with its offset', () => {
    expect(localIso({ occurred_at: '2026-11-25T08:58:00.000Z', tz_offset: 60 })).toBe('2026-11-25T09:58:00+01:00');
    expect(localIso({ occurred_at: '2026-11-25T08:58:00.000Z', tz_offset: -330 })).toBe('2026-11-25T03:28:00-05:30');
  });
});

describe('toCsv', () => {
  it('has one row per event and one column per measure, quoting what needs it', () => {
    const csv = toCsv(
      [tile('a', 'Run'), tile('b', 'Sleep, "deep"')],
      [field('f1', 'a', 'Distance', 'km'), field('f2', 'a', 'Mood', null), field('fx', 'gone', 'Orphan', null)],
      [
        event({ measures: { f1: 5.2 }, note: 'line\nbreak' }),
        event({ tile_id: 'b', occurred_at: '2026-11-24T22:00:00.000Z', ended_at: '2026-11-25T05:30:00.000Z' }),
        event({ tile_id: 'unknown' }),
      ],
    );
    expect(csv.split('\n')).toEqual([
      'tile,local_time,utc_time,local_end,duration_min,note,Run / Distance (km),Run / Mood',
      'Run,2026-11-25T09:58:00+01:00,2026-11-25T08:58:00.000Z,,,"line',
      'break",5.2,',
      '"Sleep, ""deep""",2026-11-24T23:00:00+01:00,2026-11-24T22:00:00.000Z,2026-11-25T06:30:00+01:00,450,,,',
      '',
    ]);
  });
});

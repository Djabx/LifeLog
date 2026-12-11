import { describe, expect, it } from 'vitest';
import { localIso, toCsv } from './csv';
import type { LifeEvent, Tracker, TrackerField } from '../types';

const meta = { created_at: '', updated_at: '', deleted_at: null, device_id: '' };
const tracker = (id: string, name: string) => ({ ...meta, id, name }) as Tracker;
const field = (id: string, tracker_id: string, name: string, unit: string | null) =>
  ({ ...meta, id, tracker_id, name, unit, sort_order: 0 }) as TrackerField;
const event = (e: Partial<LifeEvent>) =>
  ({
    ...meta,
    id: 'e',
    tracker_id: 'a',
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
      [tracker('a', 'Run'), tracker('b', 'Sleep, "deep"')],
      [field('f1', 'a', 'Distance', 'km'), field('f2', 'a', 'Mood', null), field('fx', 'gone', 'Orphan', null)],
      [
        event({ measures: { f1: 5.2 }, note: 'line\nbreak' }),
        event({ tracker_id: 'b', occurred_at: '2026-11-24T22:00:00.000Z', ended_at: '2026-11-25T05:30:00.000Z' }),
        event({ tracker_id: 'unknown' }),
      ],
    );
    expect(csv.split('\n')).toEqual([
      'tracker,local_time,utc_time,local_end,duration_min,note,Run / Distance (km),Run / Mood',
      'Run,2026-11-25T09:58:00+01:00,2026-11-25T08:58:00.000Z,,,"line',
      'break",5.2,',
      '"Sleep, ""deep""",2026-11-24T23:00:00+01:00,2026-11-24T22:00:00.000Z,2026-11-25T06:30:00+01:00,450,,,',
      '',
    ]);
  });
});

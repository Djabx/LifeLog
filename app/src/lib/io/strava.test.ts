import { describe, expect, it } from 'vitest';
import { buildMapping, defaultChoices, isStravaExport } from './strava';

const slot = (_: string, f: string) => f;

describe('Strava export', () => {
  it('is recognised by its csv and its folder', () => {
    expect(isStravaExport([{ name: 'activities.csv' }, { name: 'activities/1.gpx' }])).toBe(true);
    expect(isStravaExport([{ name: 'activities.csv' }])).toBe(false);
    expect(isStravaExport([{ name: 'lifelog.sqlite' }])).toBe(false);
  });

  it('proposes the tracker of the same name, else a new one', () => {
    const c = defaultChoices(['Run', 'Ride'], [{ id: 't1', name: ' run ', archived_at: null }, { id: 't2', name: 'Ride', archived_at: '2026-01-01' }]);
    expect(c.Run).toEqual({ kind: 'tracker', id: 't1' });
    expect(c.Ride).toEqual({ kind: 'new', name: 'Ride' });
  });

  it('builds the body of the run', () => {
    const fields = [
      { id: 'f1', tracker_id: 't1', name: 'Distance', unit: 'm' },
      { id: 'f2', tracker_id: 't2', name: 'Distance', unit: 'km' },
    ];
    const m = buildMapping(
      { Run: { kind: 'tracker', id: 't1' }, Ride: { kind: 'new', name: ' ' }, Yoga: { kind: 'skip' } },
      fields,
      (id) => id === 't1',
      slot,
    );
    expect(Object.keys(m).sort()).toEqual(['Ride', 'Run']);
    expect(m.Run.tracker_id).toBe('t1');
    expect(m.Run.span).toBe(true);
    expect(m.Run.fields?.distance).toEqual({ id: 'f1', factor: 1000 });
    expect(m.Ride.create).toEqual({ name: 'Ride', icon: '🗺️', group: null, fields: ['Distance', 'Duration', 'Elevation gain'] });
  });
});

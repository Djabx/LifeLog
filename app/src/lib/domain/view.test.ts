import { describe, expect, it } from 'vitest';
import { buildView, digestOf, measuredEvents, periodAvg, periodSum, summaryOf, RECENT } from './view';
import type { LifeEvent, Tracker, TrackerField } from '../types';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const tracker = (over: Partial<Tracker> = {}): Tracker =>
  ({
    id: 't',
    name: 'Pas',
    icon: null,
    color: null,
    polarity: 'neutral',
    display_mode: 'frequency',
    goal_kind: null,
    goal_count: null,
    goal_period: null,
    sort_order: 0,
    archived_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '',
    deleted_at: null,
    device_id: '',
    ...over,
  }) as Tracker;
const field = (id: string): TrackerField => ({
  id,
  tracker_id: 't',
  name: id,
  unit: null,
  sort_order: 0,
  created_at: '',
  updated_at: '',
  deleted_at: null,
  device_id: '',
});
const ev = (at: string, measures: Record<string, number> | null = null, extra: Partial<LifeEvent> = {}): LifeEvent =>
  ({
    id: at + JSON.stringify(measures),
    tracker_id: 't',
    occurred_at: at,
    tz_offset: 0,
    measures,
    note: null,
    ...extra,
  }) as LifeEvent;

describe('buildView', () => {
  it('splits past, planned and running entries', () => {
    const span = tracker({ span: 1 });
    const v = buildView(
      span,
      [],
      [
        ev('2026-12-05T22:00:00Z', null, { ended_at: '2026-12-06T06:00:00Z' }),
        ev('2026-12-06T11:00:00Z'),
        ev('2026-12-07T09:00:00Z'),
      ],
      NOW,
      0,
    );
    expect(v.events).toHaveLength(1);
    expect(v.running?.occurred_at).toBe('2026-12-06T11:00:00Z');
    expect(v.upcoming).toHaveLength(1);
  });

  it('treats a period whose planned end is ahead as running, not finished', () => {
    const span = tracker({ span: 1 });
    const v = buildView(span, [], [ev('2026-12-01T14:30:00Z', null, { ended_at: '2026-12-10T22:00:00Z' })], NOW, 0);
    expect(v.running?.ended_at).toBe('2026-12-10T22:00:00Z');
    expect(v.events).toHaveLength(0);
    expect(v.span?.last).toBeNull();
  });

  it('leaves out the entries the filter refuses', () => {
    const v = buildView(
      tracker(),
      [],
      [ev('2026-12-01T10:00:00Z', null, { note: 'x' }), ev('2026-12-02T10:00:00Z')],
      NOW,
      0,
      (e) => e.note !== 'x',
    );
    expect(v.stats.count).toBe(1);
  });
});

describe('digest', () => {
  const f = field('km');
  const runs = [1, 2, 3].map((n) => ev(`2026-12-0${n}T10:00:00Z`, { km: n }));

  it('keeps the recent entries of a measure tile, and the total of the period', () => {
    const d = digestOf(runs, [f], { kind: 'measure', field: 'km', agg: 'sum', period: 'month' }, false, NOW, 0);
    expect(d.recent.map((e) => e.measures!.km)).toEqual([1, 2, 3]);
    expect(d.sum).toBe(6);
    expect(d.firstAt).toBe(Date.parse('2026-12-01T10:00:00Z'));
    expect(d.summary).toBeNull();
  });

  it('summarises the first measure for an average tile, and nothing for a span', () => {
    expect(digestOf(runs, [f], { kind: 'avg' }, false, NOW, 0).summary?.average).toBe(2);
    expect(digestOf(runs, [f], { kind: 'avg' }, true, NOW, 0).summary).toBeNull();
    expect(digestOf([], [], { kind: 'since' }, false, NOW, 0).firstAt).toBeNull();
  });

  it('keeps at most the last RECENT entries, oldest first', () => {
    const many = Array.from({ length: RECENT + 5 }, (_, i) =>
      ev(`2026-11-${String(i + 1).padStart(2, '0')}T10:00:00Z`, { km: i }),
    );
    const last = measuredEvents(many, [f]);
    expect(last).toHaveLength(RECENT);
    expect(last.at(-1)!.measures!.km).toBe(RECENT + 4);
  });

  it('sums the period of now only', () => {
    expect(periodSum([...runs, ev('2026-11-30T10:00:00Z', { km: 100 })], 'km', 'month', NOW, 0)).toBe(6);
  });

  it('averages the measure over the period of now only, and says nothing when there is no entry', () => {
    expect(periodAvg([...runs, ev('2026-11-30T10:00:00Z', { km: 100 })], 'km', 'month', NOW, 0)).toBe(2);
    expect(periodAvg(runs, 'other', 'month', NOW, 0)).toBeNull();
    expect(digestOf(runs, [f], { kind: 'measure', field: 'km', agg: 'avg', period: 'month' }, false, NOW, 0).avg).toBe(
      2,
    );
  });
});

describe('summaryOf', () => {
  it('drops the entries and the per-day and per-gap statistics', () => {
    const v = summaryOf(buildView(tracker(), [], [ev('2026-12-01T10:00:00Z'), ev('2026-12-03T10:00:00Z')], NOW, 0));
    expect(v.events).toEqual([]);
    expect(v.stats.gaps).toEqual([]);
    expect(v.stats.perDay.size).toBe(0);
    expect(v.stats.count).toBe(2);
  });
});

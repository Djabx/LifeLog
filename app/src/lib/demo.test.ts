import { describe, expect, it } from 'vitest';
import { demoData } from './demo';

const NOW = Date.parse('2026-11-30T15:00:00Z');
const DAY = 86_400_000;

describe('demo data', () => {
  it('is the same for the same day and seed', () => {
    expect(demoData(NOW)).toEqual(demoData(NOW));
    expect(demoData(NOW, 1)).not.toEqual(demoData(NOW, 2));
  });

  it('builds trackers from the templates, with months of history', () => {
    const demo = demoData(NOW);
    expect(demo.map((d) => d.tracker.icon)).toEqual(['🧘', '🚬', '🏃', '😴', '☕', '🎸', '⚖️']);
    expect(demo.every((d) => d.tracker.name.endsWith(' (demo)'))).toBe(true);
    expect(demo.every((d) => d.tracker.grp === 'Demo')).toBe(true);
    for (const d of demo) {
      expect(d.events.length).toBeGreaterThan(4);
      // One value per field.
      for (const e of d.events) expect(e.values?.length ?? 0).toBe(e.values ? d.fields.length : 0);
    }
    const sleep = demo.find((d) => d.tracker.span === 1)!;
    expect(sleep.events.every((e) => e.ended_at && Date.parse(e.ended_at) > Date.parse(e.occurred_at))).toBe(true);
  });

  it('is in the past, except one planned concert', () => {
    const future = demoData(NOW).flatMap((d) =>
      d.events.filter((e) => Date.parse(e.occurred_at) > NOW).map(() => d.tracker.icon),
    );
    expect(future).toEqual(['🎸']);
  });

  it('last meditated 3 days ago, and has a quit smoker', () => {
    const [meditation, cigarettes] = demoData(NOW);
    const last = Math.max(...meditation.events.map((e) => Date.parse(e.occurred_at)));
    expect(NOW - last).toBeGreaterThan(2 * DAY);
    expect(NOW - last).toBeLessThan(4 * DAY);
    expect(meditation.tracker.display).toBe('since');
    const recent = cigarettes.events.filter((e) => NOW - Date.parse(e.occurred_at) < 69 * DAY);
    expect(recent).toHaveLength(1);
  });
});

import { describe, expect, it } from 'vitest';
import { spanFigure } from './figure';
import { buildView } from './domain/view';
import type { LifeEvent, Tracker } from './types';

const NOW = Date.parse('2026-12-07T10:00:00Z');
const tracker = { id: 't', name: 'Jours sans elle', polarity: 'neutral', display_mode: 'frequency', span: 1, sort_order: 0, created_at: '2026-01-01T00:00:00Z' } as unknown as Tracker;
const period = (from: string, to: string | null): LifeEvent => ({ id: from, tracker_id: 't', occurred_at: from, ended_at: to, tz_offset: 0, measures: null, note: null }) as LifeEvent;
const view = (events: LifeEvent[]) => buildView(tracker, [], events, NOW, 0);

describe('spanFigure', () => {
  it('says a period with a planned end is running, and when it should end', () => {
    const f = spanFigure(view([period('2026-12-06T14:30:00Z', '2026-12-16T22:00:00Z')]), NOW);
    expect(f.big).toBe('Ends in 9 days');
    expect(f.live).toMatch(/^Running · ends .*16 Dec$/);
    expect(f.sub).toMatch(/^Started .*6 Dec, \d.* · for .*$/);
    expect(f.bar).toBeGreaterThan(0.07);
    expect(f.bar).toBeLessThan(0.09);
    expect(f.sub).not.toContain('last time');
  });

  it('says only the time when the period started today', () => {
    const f = spanFigure(view([period('2026-12-07T08:00:00Z', null)]), NOW);
    expect(f.big).not.toContain('Ends');
    expect(f.live).toMatch(/^Running since \d/);
    expect(f.bar).toBeUndefined();
  });

  it('shows the last finished period, the average length and the next planned period apart', () => {
    const f = spanFigure(
      view([
        period('2026-09-28T13:15:00Z', '2026-10-17T18:45:00Z'),
        period('2026-10-24T15:15:00Z', '2026-12-04T22:30:00Z'),
        period('2026-12-16T09:00:00Z', '2026-12-20T09:00:00Z'),
      ]),
      NOW,
    );
    expect(f.live).toBeUndefined();
    expect(f.sub).toMatch(/^ended .* · next period in 9 days$/);
    expect(f.sub).toContain('next period in 9 days');
    expect(f.sub).not.toContain('average');
  });

  it('only announces the next period when nothing has happened yet', () => {
    const f = spanFigure(view([period('2026-12-16T09:00:00Z', null)]), NOW);
    expect(f.none).toBe(true);
    expect(f.sub).toBe('next period in 9 days');
  });
});

import { describe, expect, it } from 'vitest';
import {
  autoDisplay,
  displayOptions,
  lockedOptions,
  formatDisplay,
  parseDisplay,
  resolveDisplay,
  validDisplay,
} from './display';

const t = {
  span: null,
  show_next: null,
  display_mode: 'frequency' as const,
  goal_kind: null,
  goal_count: null,
  goal_period: null,
  display: null,
};
const goal = { goal_kind: 'max' as const, goal_count: 10, goal_period: 'week' as const };
const f = [{ id: 'glasses' }];

describe('display choice', () => {
  it('reads and writes the stored value', () => {
    for (const s of [
      'since',
      'count',
      'span',
      'next',
      'avg',
      'goal',
      'measure:glasses:last',
      'measure:glasses:sum:week',
      'measure:glasses:avg:month',
    ]) {
      expect(formatDisplay(parseDisplay(s))).toBe(s);
    }
    expect(parseDisplay('measure:glasses:sum:week')).toEqual({
      kind: 'measure',
      field: 'glasses',
      agg: 'sum',
      period: 'week',
    });
    expect(parseDisplay('measure:glasses:avg:month')).toEqual({
      kind: 'measure',
      field: 'glasses',
      agg: 'avg',
      period: 'month',
    });
    expect(validDisplay('measure:x:avg:year')).toBeNull();
    expect(validDisplay('nonsense')).toBeNull();
    expect(validDisplay('measure:x:sum:year')).toBeNull();
    expect(validDisplay(3)).toBeNull();
    expect(validDisplay(null)).toBeNull();
  });

  it('picks a sensible default from the kind of tracker', () => {
    expect(autoDisplay({ ...t, span: 1 }, [], 3, false).kind).toBe('span');
    expect(autoDisplay({ ...t, show_next: 1 }, [], 3, false).kind).toBe('next');
    expect(autoDisplay({ ...t, display_mode: 'abstinence', ...goal }, f, 3, false).kind).toBe('since');
    expect(autoDisplay(t, f, 3, false)).toEqual({ kind: 'measure' });
    expect(autoDisplay({ ...t, ...goal }, [], 3, false).kind).toBe('goal');
    expect(autoDisplay(t, [], 0, true).kind).toBe('next');
    expect(autoDisplay(t, [], 2, true).kind).toBe('count');
  });

  it('offers only the choices that make sense', () => {
    expect(displayOptions(t, [], false).map((d) => d.kind)).toEqual(['since', 'count', 'avg']);
    expect(displayOptions({ ...t, span: 1, ...goal }, [], true).map((d) => d.kind)).toEqual([
      'span',
      'since',
      'next',
      'avg',
      'goal',
    ]);
    expect(displayOptions(t, f, false).map(formatDisplay)).toEqual(['since', 'count', 'measure:glasses:last', 'avg']);
    // The measure keeps its own settings once chosen.
    const chosen = parseDisplay('measure:glasses:sum:week');
    expect(displayOptions(t, f, false, chosen).map(formatDisplay)).toContain('measure:glasses:sum:week');
  });

  it('tells what would offer the other choices', () => {
    const locked = (...a: Parameters<typeof lockedOptions>) =>
      lockedOptions(...a).map((l) => `${l.display.kind}:${l.unlock}`);
    expect(locked(t, [], false)).toEqual(['span:span', 'next:plan', 'measure:fields', 'goal:goal']);
    // Nothing locked once everything is there; a span tracker never asks for « Number of times ».
    expect(locked({ ...t, span: 1, ...goal }, f, true)).toEqual([]);
    expect(locked({ ...t, show_next: 1 }, f, false)).toEqual(['span:span', 'goal:goal']);
  });

  it('falls back to the default when the choice no longer applies', () => {
    expect(resolveDisplay({ ...t, display: 'goal' }, [], 1, false).kind).toBe('count');
    expect(resolveDisplay({ ...t, display: 'measure:gone:last' }, [], 1, false).kind).toBe('count');
    expect(resolveDisplay({ ...t, display: 'since', ...goal }, [], 1, false).kind).toBe('since');
  });
});

import { describe, expect, it } from 'vitest';
import { DAY, dayKey, dayNumber, keyFromDayNumber, periodKey } from './time';

describe('day keys', () => {
  it('turns an instant and a UTC offset into the local day', () => {
    const ms = Date.parse('2026-12-06T23:30:00Z');
    expect(dayKey(ms, 0)).toBe('2026-12-06');
    expect(dayKey(ms, 60)).toBe('2026-12-07');
    expect(dayKey(ms, -24 * 60)).toBe('2026-12-05');
    expect(dayKey(Date.parse('1969-12-31T23:59:59Z'), 0)).toBe('1969-12-31');
  });

  it('round-trips day numbers and keeps answering the same once cached', () => {
    const n = dayNumber('2026-12-06');
    expect(dayNumber('2026-12-06')).toBe(n);
    expect(keyFromDayNumber(n)).toBe('2026-12-06');
    expect(keyFromDayNumber(n)).toBe('2026-12-06');
    expect(keyFromDayNumber(n + 1)).toBe('2026-12-07');
    expect(n * DAY).toBe(Date.parse('2026-12-06T00:00:00Z'));
  });

  it('keys weeks on Monday', () => {
    expect(periodKey('2026-12-06', 'week')).toBe('2026-11-30');
  });
});

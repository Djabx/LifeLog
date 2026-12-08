import { describe, expect, it } from 'vitest';
import { i18n } from './i18n/index.svelte';
import { rangeLabel } from './chart-range';

describe('rangeLabel', () => {
  i18n.lang = 'en';

  it('shows plain years', () => {
    expect(rangeLabel('2017', '2026', 'year')).toBe('2017 – 2026');
  });

  it('shows months from the first to the last', () => {
    expect(rangeLabel('2025-12', '2026-11', 'month')).toBe('Dec 2025 – Nov 2026');
  });

  it('ends a week range on the Sunday of the last week', () => {
    expect(rangeLabel('2026-11-02', '2026-11-16', 'week')).toBe('2 Nov – 22 Nov 2026');
  });

  it('keeps the last day for a day range', () => {
    expect(rangeLabel('2026-11-03', '2026-11-16', 'day')).toBe('3 Nov – 16 Nov 2026');
  });
});

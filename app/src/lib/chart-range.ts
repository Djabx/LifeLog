import { fmtKey } from './i18n/index.svelte';
import type { ChartPeriod } from './types';

/** How many periods the chart shows for each period kind. */
export const CHART_WINDOW: Record<ChartPeriod, number> = { day: 14, week: 12, month: 12, year: 10 };

/** « 3 – 16 nov. 2026 », « déc. 2025 – nov. 2026 », « 2017 – 2026 » for the keys of the first and last bars. */
export function rangeLabel(first: string, last: string, period: ChartPeriod): string {
  if (period === 'year') return `${first} – ${last}`;
  if (period === 'month')
    return `${fmtKey(first, { month: 'short', year: 'numeric' })} – ${fmtKey(last, { month: 'short', year: 'numeric' })}`;
  // Week: from the Monday of the first to the Sunday of the last.
  const end =
    period === 'week' ? new Date(Date.parse(last + 'T12:00:00Z') + 6 * 86_400_000).toISOString().slice(0, 10) : last;
  return `${fmtKey(first, { day: 'numeric', month: 'short' })} – ${fmtKey(end, { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

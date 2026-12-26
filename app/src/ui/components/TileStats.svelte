<script lang="ts" module>
  /** `show`: `count`, `all`, or the id of a measure. */
  export type ChartView = { period: ChartPeriod; offset: number; show: string };
</script>

<script lang="ts">
  import { bareValue, fieldTitle, measureText } from '../../lib/reading';
  import { CHART_WINDOW, rangeLabel } from '../../lib/chart-range';
  import { clock } from '../../lib/state.svelte';
  import {
    clockDuration,
    fmtMinuteOfDay,
    fmtTime,
    fmtKey,
    fmtNumber,
    humanDuration,
    t,
  } from '../../lib/i18n/index.svelte';
  import { evDay, leadPeriods, periodSeries, periodWindow } from '../../lib/domain/stats';
  import {
    daysInRange,
    fieldSummariesOfDays,
    measureSeriesOfDays,
    periodTotals,
    type DayWeight,
    type DayTotal,
  } from '../../lib/domain/days';
  import { dayKey, periodKey } from '../../lib/domain/time';
  import { localOffset } from '../../lib/db/store';
  import { PALETTE } from '../../lib/templates';
  import LineChart from './LineChart.svelte';
  import type { ChartPeriod, LifeEvent } from '../../lib/types';
  import GoalBar from './GoalBar.svelte';
  import StatsCalendar from './StatsCalendar.svelte';
  import BarChart from './BarChart.svelte';
  import SpanBars from './SpanBars.svelte';
  import { durationOf } from '../../lib/domain/span';
  import type { TileView } from '../../lib/domain/view';

  /** The statistics tab of a tile: figures, goal, chart and calendar. */
  let {
    view,
    days,
    color,
    chart = $bindable(),
    loadDay,
    onopen,
  }: {
    /** The view without the origins switched off. */
    view: TileView;
    /** The shown entries' totals per day. */
    days: DayTotal[];
    color: string;
    /** What the chart shows; `offset`: windows gone back into the past (0 = up to the current period). */
    chart: ChartView;
    loadDay: (day: string) => Promise<LifeEvent[]>;
    onopen: (e: LifeEvent) => void;
  } = $props();

  /** Span tiles chart hours per period; the others count events. */
  const hours = (e: LifeEvent) => durationOf(e) / 3_600_000;
  const barWeight = $derived<DayWeight>(view.span ? 'hours' : 'count');
  /** Up to half the chart goes to the periods ahead that hold planned events. */
  const lead = $derived(
    leadPeriods(view.upcoming, chart.period, clock.now, localOffset(), Math.floor(CHART_WINDOW[chart.period] / 2)),
  );
  const series = $derived(
    periodWindow(
      periodTotals(days, chart.period, barWeight),
      chart.period,
      CHART_WINDOW[chart.period],
      clock.now,
      localOffset(),
      chart.offset,
      lead,
    ),
  );
  /** Planned events of the same periods, drawn on top of the bars. */
  const plannedSeries = $derived(
    periodSeries(
      view.upcoming,
      chart.period,
      CHART_WINDOW[chart.period],
      clock.now,
      localOffset(),
      chart.offset,
      view.span ? hours : undefined,
      lead,
    ),
  );
  const bars = $derived(series.map((d, i) => ({ ...d, planned: plannedSeries[i]?.count ?? 0 })));
  const seriesTotal = $derived(series.reduce((n, d) => n + d.count, 0));
  const plannedTotal = $derived(plannedSeries.reduce((n, d) => n + d.count, 0));
  /** A goal of a span tile is in minutes: « 7 h ». */
  const goalAmount = (n: number) => (view.span ? clockDuration(n * 60_000) : String(n));

  const shownFields = $derived(chart.show === 'all' ? view.fields : view.fields.filter((f) => f.id === chart.show));
  /** Curve colours: the tile's first, then the palette. */
  const lineColors = $derived([view.tile.color ?? PALETTE[0], ...PALETTE.filter((c) => c !== view.tile.color)]);
  const lineSeries = $derived(
    shownFields.map((f, i) => ({
      name: fieldTitle(f),
      fmt: (n: number) => bareValue(f, n, 1),
      color: lineColors[i % lineColors.length],
      points: measureSeriesOfDays(
        days,
        f.id,
        chart.period,
        series.map((d) => d.key),
      ),
    })),
  );
  /** The axis reads as the measures do when they share a unit, else in plain numbers. */
  const axisField = $derived(new Set(shownFields.map((f) => f.unit)).size === 1 ? shownFields[0] : { unit: null });
  /** Average, min, max and total of each measure over the displayed range. */
  const rangeSummaries = $derived(
    series.length
      ? fieldSummariesOfDays(view.fields, daysInRange(days, chart.period, series[0].key, series[series.length - 1].key))
      : [],
  );
  /** There are events left before the displayed window. */
  const hasOlder = $derived(
    chart.offset < 0 || (!!series.length && !!days.length && periodKey(days[0].day, chart.period) < series[0].key),
  );
  /** Later periods: back towards today, or ahead to the planned events. */
  const hasNewer = $derived(
    chart.offset > 0 ||
      (!!series.length && view.upcoming.some((e) => periodKey(evDay(e), chart.period) > series[series.length - 1].key)),
  );
  function setPeriod(p: ChartPeriod) {
    chart.period = p;
    chart.offset = 0;
  }
  /** The calendar follows the measure picked for the chart; « all measures » keeps the count. */
  const calField = $derived(view.fields.find((f) => f.id === chart.show) ?? null);
  const calWeight = $derived<DayWeight>(calField ? { field: calField.id } : view.span ? 'hours' : 'count');

  /** One line about an event in the calendar's day list: when, how long, its measures and note. */
  function eventLine(e: LifeEvent): string {
    const start = Date.parse(e.occurred_at);
    const when = e.ended_at
      ? `${fmtTime(start)} → ${fmtTime(Date.parse(e.ended_at))} · ${clockDuration(durationOf(e))}`
      : fmtTime(start);
    return [when, measureText(view.fields, e), e.note].filter(Boolean).join(' · ');
  }

  function periodLabel(key: string): string {
    if (chart.period === 'year') return key;
    if (chart.period === 'month') return fmtKey(key, { month: 'short' });
    return fmtKey(key, { day: 'numeric', month: 'numeric' });
  }
</script>

{#if view.span}
  {#if view.span.recent.length}
    <section class="section">
      <h2>{t('span.recent', { n: view.span.recent.length })}</h2>
      <div class="card"><SpanBars bars={view.span.recent} {color} onpick={(b) => onopen(b.event)} /></div>
    </section>
  {/if}
  <section class="section">
    <div class="stats-grid">
      <div class="stat">
        <div class="label">{t('span.avgLen')}</div>
        <div class="value">{view.span.avgMs !== null ? clockDuration(view.span.avgMs) : '–'}</div>
      </div>
      <div class="stat">
        <div class="label">{t('span.longest')}</div>
        <div class="value">{view.span.longestMs ? clockDuration(view.span.longestMs) : '–'}</div>
      </div>
      <div class="stat">
        <div class="label">{t('span.avgStart')}</div>
        <div class="value">{view.span.avgStart !== null ? fmtMinuteOfDay(view.span.avgStart) : '–'}</div>
      </div>
      <div class="stat">
        <div class="label">{t('span.avgEnd')}</div>
        <div class="value">{view.span.avgEnd !== null ? fmtMinuteOfDay(view.span.avgEnd) : '–'}</div>
      </div>
      <div class="stat">
        <div class="label">{t('detail.total')}</div>
        <div class="value">{view.stats.count}</div>
      </div>
      <div class="stat">
        <div class="label">{t('detail.streak')}</div>
        <div class="value">{t('detail.days', { n: view.stats.currentStreak })}</div>
      </div>
    </div>
  </section>
{:else}
  <section class="section">
    <div class="stats-grid">
      {#if view.tile.display_mode === 'abstinence' && view.stats.longestGap}
        <div class="stat">
          <div class="label">{t('detail.record')}</div>
          <div class="value">{humanDuration(view.stats.longestGap.from, view.stats.longestGap.to)}</div>
        </div>
      {/if}
      <div class="stat">
        <div class="label">{t('detail.total')}</div>
        <div class="value">{view.stats.count}</div>
      </div>
      <div class="stat">
        <div class="label">{t('detail.thisWeek')}</div>
        <div class="value">{view.stats.thisWeek}</div>
      </div>
      <div class="stat">
        <div class="label">{t('detail.thisMonth')}</div>
        <div class="value">{view.stats.thisMonth}</div>
      </div>
      <div class="stat">
        <div class="label">{t('detail.thisYear')}</div>
        <div class="value">{view.stats.thisYear}</div>
      </div>
      <div class="stat">
        <div class="label">{t('detail.streak')}</div>
        <div class="value">{t('detail.days', { n: view.stats.currentStreak })}</div>
      </div>
      <div class="stat">
        <div class="label">{t('detail.bestStreak')}</div>
        <div class="value">{t('detail.days', { n: view.stats.longestStreak })}</div>
      </div>
    </div>
  </section>
{/if}

{#if view.goal}
  <section class="section">
    <h2>{t('detail.goal')}</h2>
    <div class="card">
      <strong>
        {t(view.goal.kind === 'max' ? 'detail.goal.max' : 'detail.goal.min', {
          n: goalAmount(view.goal.target),
          period: t(`period.${view.goal.period}`),
        })}
      </strong>
      <GoalBar goal={view.goal} />
      <p class="small muted" style="margin:8px 0 0">
        {t('detail.goal.streak', { n: view.goal.streak, best: view.goal.bestStreak })}
      </p>
    </div>
  </section>
{/if}

<section class="section">
  <div class="row" style="justify-content:space-between">
    <h2 class="h2" style="margin:0">{t('detail.chart', { period: t(`period.${chart.period}`) })}</h2>
    <div class="segmented">
      {#each ['day', 'week', 'month', 'year'] as const as p (p)}
        <button aria-pressed={chart.period === p} onclick={() => setPeriod(p)}>{t(`period.${p}`)}</button>
      {/each}
    </div>
  </div>
  {#if view.fields.length}
    <div class="segmented show" role="group" aria-label={t('detail.chart.show')}>
      <button aria-pressed={chart.show === 'count'} onclick={() => (chart.show = 'count')}>
        {t('detail.chart.count')}
      </button>
      {#each view.fields as f (f.id)}
        <button aria-pressed={chart.show === f.id} onclick={() => (chart.show = f.id)}>{f.name}</button>
      {/each}
      {#if view.fields.length > 1}
        <button aria-pressed={chart.show === 'all'} onclick={() => (chart.show = 'all')}>
          {t('detail.chart.allMeasures')}
        </button>
      {/if}
    </div>
  {/if}
  <div class="card" style="margin-top:8px">
    <div class="row chart-nav">
      <button
        class="icon-btn"
        disabled={!hasOlder}
        onclick={() => chart.offset++}
        aria-label={t('detail.chart.older')}
        title={t('detail.chart.older')}
      >
        ‹
      </button>
      <div class="grow range">
        <div>{series.length ? rangeLabel(series[0].key, series[series.length - 1].key, chart.period) : ''}</div>
        <div class="small muted">
          {view.span
            ? t('span.total', { d: clockDuration(seriesTotal * 3_600_000) })
            : t('detail.chart.total', { n: seriesTotal })}{#if plannedTotal}{' · '}{view.span
              ? t('span.planned', { d: clockDuration(plannedTotal * 3_600_000) })
              : t('detail.chart.planned', { n: plannedTotal })}{/if}
        </div>
        {#if chart.offset !== 0}
          <button class="linkish small" onclick={() => (chart.offset = 0)}>{t('detail.chart.latest')}</button>
        {/if}
      </div>
      <button
        class="icon-btn"
        disabled={!hasNewer}
        onclick={() => chart.offset--}
        aria-label={t('detail.chart.newer')}
        title={t('detail.chart.newer')}
      >
        ›
      </button>
    </div>
    {#if chart.show === 'count' || !lineSeries.length}
      <BarChart
        data={bars}
        {color}
        target={view.goal?.period === chart.period ? (view.span ? view.goal.target / 60 : view.goal.target) : null}
        labelOf={periodLabel}
        fmt={view.span ? (n) => fmtNumber(n, n < 10 ? 1 : 0) : String}
      />
    {:else}
      <LineChart series={lineSeries} labelOf={periodLabel} fmt={(n) => bareValue(axisField, n, 1)} />
      <p class="small muted" style="margin:4px 0 0;text-align:center">
        {t('detail.chart.avgHint', { period: t(`period.${chart.period}`) })}
      </p>
    {/if}
    {#if rangeSummaries.some((m) => m.count)}
      <table class="measures">
        <thead>
          <tr>
            <th scope="col">{t('detail.measures.range')}</th>
            <th scope="col">{t('detail.measure.avg')}</th>
            <th scope="col">{t('detail.measure.minmax')}</th>
            <th scope="col">{t('detail.measure.total')}</th>
          </tr>
        </thead>
        <tbody>
          {#each rangeSummaries as m (m.field.id)}
            <tr>
              <th scope="row">{fieldTitle(m.field)}</th>
              {#if m.count}
                <td>{bareValue(m.field, m.average ?? 0, 1)}</td>
                <td>{bareValue(m.field, m.min ?? 0)} – {bareValue(m.field, m.max ?? 0)}</td>
                <td>{bareValue(m.field, m.total)}</td>
              {:else}
                <td>–</td><td>–</td><td>–</td>
              {/if}
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
  </div>
</section>

<section class="section">
  <h2>{t('detail.calendar')}</h2>
  <div class="card">
    <StatsCalendar
      {days}
      {loadDay}
      upcoming={view.upcoming}
      todayKey={dayKey(clock.now, localOffset())}
      {color}
      weight={calWeight}
      measure={calField ? fieldTitle(calField) : null}
      span={!!view.span && !calField}
      describe={eventLine}
      onpick={onopen}
    />
  </div>
</section>

<style>
  .h2 {
    font-size: 1.05rem;
    font-weight: 700;
  }
  .chart-nav {
    margin-bottom: 8px;
    flex-wrap: nowrap;
  }
  .segmented.show {
    margin-top: 8px;
  }
  .measures {
    width: 100%;
    border-collapse: collapse;
    margin-top: 12px;
    font-size: 0.85rem;
    font-variant-numeric: tabular-nums;
  }
  .measures th,
  .measures td {
    padding: 6px 4px;
    text-align: right;
    border-top: 1px solid var(--border);
  }
  .measures thead th {
    color: var(--muted);
    font-weight: 500;
    border-top: 0;
  }
  .measures th[scope='row'],
  .measures thead th:first-child {
    text-align: left;
    font-weight: 600;
  }
  .chart-nav .range {
    text-align: center;
    font-weight: 600;
  }
  .chart-nav .linkish {
    border: 0;
    background: none;
    padding: 0;
    color: var(--accent);
    cursor: pointer;
    font: inherit;
    text-decoration: underline;
  }
  .chart-nav .icon-btn:disabled {
    opacity: 0.3;
    cursor: default;
  }
</style>

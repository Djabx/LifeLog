<script lang="ts" module>
  /** `show`: `count`, `all`, or the id of a measure. */
  export type ChartView = { period: ChartPeriod; offset: number; show: string };
</script>

<script lang="ts">
  import { bareValue, fieldTitle, measureText, msOf, valueText } from '../../lib/reading';
  import { CHART_WINDOW, rangeLabel } from '../../lib/chart-range';
  import { clock } from '../../lib/state.svelte';
  import {
    clockDuration,
    fmtMinuteOfDay,
    fmtTime,
    fmtKey,
    fmtCompact,
    fmtNumber,
    humanDuration,
    t,
  } from '../../lib/i18n/index.svelte';
  import { evDay, leadPeriods, periodSeries, periodWindow } from '../../lib/domain/stats';
  import {
    daysInRange,
    fieldSummariesOfDays,
    measureSeriesOfDays,
    periodFigures,
    periodTotals,
    type DayWeight,
    type DayTotal,
  } from '../../lib/domain/days';
  import { totals } from '../../lib/domain/overview';
  import { dayKey, periodKey, previousPeriod } from '../../lib/domain/time';
  import { localOffset } from '../../lib/db/store';
  import { PALETTE } from '../../lib/templates';
  import LineChart from './LineChart.svelte';
  import type { ChartPeriod, LifeEvent, TileField } from '../../lib/types';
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
    /** The period and the measure of the whole tab; `offset`: windows gone back into the past (0 = up to the current period). */
    chart: ChartView;
    loadDay: (day: string) => Promise<LifeEvent[]>;
    onopen: (e: LifeEvent) => void;
  } = $props();

  /** The calendar follows the measure picked for the chart; « all measures » keeps the count. */
  const calField = $derived(view.fields.find((f) => f.id === chart.show) ?? null);
  const calWeight = $derived<DayWeight>(calField ? { field: calField.id } : view.span ? 'hours' : 'count');
  /** The measure picked does not add up (a weight): its figures are averages, its chart a curve. */
  const averaged = $derived(!!calField && !totals(view.tile, calField));
  /** The measures drawn as bars of totals, one chart each, and those drawn together as curves of averages. */
  const shownFields = $derived(chart.show === 'all' ? view.fields : calField ? [calField] : []);
  const asBars = (f: TileField) => totals(view.tile, f) && !days.some((d) => (d.m[f.id]?.min ?? 0) < 0);
  const barFields = $derived(shownFields.filter(asBars));
  const curveFields = $derived(shownFields.filter((f) => !asBars(f)));

  /** Up to half the chart goes to the periods ahead that hold planned events. */
  const lead = $derived(
    leadPeriods(view.upcoming, chart.period, clock.now, localOffset(), Math.floor(CHART_WINDOW[chart.period] / 2)),
  );
  /** The bars of a measure's totals; without one, hours for a span tile and events for the others. */
  function barsOf(f: TileField | null) {
    const p = chart.period;
    const weight: DayWeight = f ? { field: f.id } : view.span ? 'hours' : 'count';
    const ofEvent = (e: LifeEvent) => (f ? (e.measures?.[f.id] ?? 0) : view.span ? durationOf(e) / 3_600_000 : 1);
    const window = [CHART_WINDOW[p], clock.now, localOffset(), chart.offset] as const;
    const done = periodWindow(periodTotals(days, p, weight), p, ...window, lead);
    /** Planned events of the same periods, drawn on top of the bars. */
    const planned = periodSeries(view.upcoming, p, ...window, ofEvent, lead);
    const sum = (list: { count: number }[]) => list.reduce((n, d) => n + d.count, 0);
    const data = done.map((d, i) => ({ ...d, planned: planned[i]?.count ?? 0 }));
    return {
      ...above(f, Math.max(0, ...data.map((d) => d.count + d.planned))),
      data,
      total: sum(done),
      planned: sum(planned),
    };
  }
  const base = $derived(barsOf(null));
  const series = $derived(base.data);
  const measureBars = $derived(barFields.map((f) => ({ field: f, ...barsOf(f) })));
  /** What the line under the range sums: the picked measure, else the events or hours. */
  const headline = $derived(chart.show !== 'all' && measureBars.length ? measureBars[0] : { field: null, ...base });

  /** A total in words: « 43 », « 161 km », « 7 h ». */
  const barText = (f: TileField | null) => (n: number) =>
    f ? valueText(f, n) : view.span ? clockDuration(n * 3_600_000) : fmtNumber(n);
  const HOUR = 3_600_000;
  /** What is written above the bars has little room: no unit, few digits. Durations are all in hours or all in minutes. */
  function above(f: TileField | null, max: number) {
    const ms = f ? (msOf(f) ?? 0) : view.span ? HOUR : 0;
    const unit: 'h' | 'min' | null = !ms ? null : max * ms >= HOUR ? 'h' : 'min';
    const short = (n: number) => {
      const v = unit ? (n * ms) / (unit === 'h' ? HOUR : 60_000) : n;
      return v >= 10_000 ? fmtCompact(v) : fmtNumber(v, v < 1 ? 2 : v < 10 ? 1 : 0);
    };
    return { unit, short };
  }
  /** A goal of a span tile is in minutes: « 7 h ». */
  const goalAmount = (n: number) => (view.span ? clockDuration(n * 60_000) : String(n));

  /** Curve colours: the tile's first, then the palette. */
  const lineColors = $derived([view.tile.color ?? PALETTE[0], ...PALETTE.filter((c) => c !== view.tile.color)]);
  const lineSeries = $derived(
    curveFields.map((f, i) => ({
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
  const axisField = $derived(new Set(curveFields.map((f) => f.unit)).size === 1 ? curveFields[0] : { unit: null });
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

  /** The figures of the picked measure (or the count), by the picked period. */
  const figures = $derived.by((): { label: string; value: string }[] => {
    const p = chart.period;
    const today = dayKey(clock.now, localOffset());
    const or = (n: number | null, text: (n: number) => string) => (n === null ? '–' : text(n));
    if (averaged && calField) {
      const f = calField;
      const text = (n: number) => valueText(f, n);
      const now = periodKey(today, p);
      const before = previousPeriod(now, p);
      const of = (list: DayTotal[]) => fieldSummariesOfDays([f], list)[0];
      const all = of(days);
      return [
        { label: t(`detail.this.${p}`), value: or(of(daysInRange(days, p, now, now)).average, text) },
        { label: t(`detail.last.${p}`), value: or(of(daysInRange(days, p, before, before)).average, text) },
        { label: t('detail.measure.avg'), value: or(all.average, text) },
        {
          label: t('detail.measure.minmax'),
          value: all.count ? `${bareValue(f, all.min!)} – ${bareValue(f, all.max!)}` : '–',
        },
      ];
    }
    const x = periodFigures(days, p, calWeight, today);
    const text = (n: number) =>
      calField ? valueText(calField, n) : view.span ? clockDuration(n * 3_600_000) : fmtNumber(n, 1);
    return [
      // The total of a period tile stays the number of periods: hours over years say little.
      view.span && !calField
        ? { label: t('span.count'), value: fmtNumber(view.stats.count) }
        : { label: t('detail.total'), value: text(x.total) },
      { label: t(`detail.this.${p}`), value: text(x.current) },
      { label: t(`detail.last.${p}`), value: or(x.previous, text) },
      { label: t(`detail.avg.${p}`), value: or(x.average, text) },
      { label: t(`detail.max.${p}`), value: or(x.max, text) },
    ];
  });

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

{#snippet barUnit(unit: 'h' | 'min' | null)}
  {#if unit}
    <p class="small muted" style="margin:4px 0 0;text-align:center">
      {t(`detail.chart.in.${unit}`, { period: t(`period.${chart.period}`) })}
    </p>
  {/if}
{/snippet}

{#snippet stat(label: string, value: string)}
  <div class="stat">
    <div class="label">{label}</div>
    <div class="value">{value}</div>
  </div>
{/snippet}

<!-- What the figures, the chart and the calendar below all follow. -->
<section class="section">
  <div class="segmented" role="group" aria-label={t('detail.period')}>
    {#each ['day', 'week', 'month', 'year'] as const as p (p)}
      <button aria-pressed={chart.period === p} onclick={() => setPeriod(p)}>{t(`period.${p}`)}</button>
    {/each}
  </div>
  {#if view.fields.length}
    <div class="segmented show" role="group" aria-label={t('detail.chart.show')}>
      <button aria-pressed={!calField && chart.show !== 'all'} onclick={() => (chart.show = 'count')}>
        {t(view.span ? 'span.duration' : 'detail.chart.count')}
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
</section>

{#if view.span}
  {#if view.span.recent.length}
    <section class="section">
      <h2>{t('span.recent', { n: view.span.recent.length })}</h2>
      <div class="card"><SpanBars bars={view.span.recent} {color} onpick={(b) => onopen(b.event)} /></div>
    </section>
  {/if}
{/if}
<section class="section">
  <div class="stats-grid">
    {#if view.span}
      {@render stat(t('span.avgLen'), view.span.avgMs !== null ? clockDuration(view.span.avgMs) : '–')}
      {@render stat(t('span.longest'), view.span.longestMs ? clockDuration(view.span.longestMs) : '–')}
      {@render stat(t('span.avgStart'), view.span.avgStart !== null ? fmtMinuteOfDay(view.span.avgStart) : '–')}
      {@render stat(t('span.avgEnd'), view.span.avgEnd !== null ? fmtMinuteOfDay(view.span.avgEnd) : '–')}
    {:else if view.tile.display_mode === 'abstinence' && view.stats.longestGap}
      {@render stat(t('detail.record'), humanDuration(view.stats.longestGap.from, view.stats.longestGap.to))}
    {/if}
    {#each figures as f (f.label)}
      {@render stat(f.label, f.value)}
    {/each}
    {@render stat(t('detail.streak'), t('detail.days', { n: view.stats.currentStreak }))}
    {#if !view.span}
      {@render stat(t('detail.bestStreak'), t('detail.days', { n: view.stats.longestStreak }))}
    {/if}
  </div>
  {#if averaged}
    <p class="small muted" style="margin:8px 0 0">{t('detail.averaged')}</p>
  {/if}
</section>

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
  <h2>{t('detail.chart', { period: t(`period.${chart.period}`) })}</h2>
  <div class="card">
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
          {headline.field || view.span
            ? t('span.total', { d: barText(headline.field)(headline.total) })
            : t('detail.chart.total', { n: headline.total })}{#if headline.planned}{' · '}{t('span.planned', {
              d: barText(headline.field)(headline.planned),
            })}{/if}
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
    {#if !shownFields.length}
      <BarChart
        data={series}
        {color}
        target={view.goal?.period === chart.period ? (view.span ? view.goal.target / 60 : view.goal.target) : null}
        labelOf={periodLabel}
        fmt={barText(null)}
        short={base.short}
      />
      {@render barUnit(base.unit)}
    {/if}
    {#each measureBars as m (m.field.id)}
      {#if chart.show === 'all'}
        <h3 class="measure">{m.field.name} <span class="muted">{barText(m.field)(m.total)}</span></h3>
      {/if}
      <BarChart data={m.data} {color} labelOf={periodLabel} fmt={barText(m.field)} short={m.short} />
      {@render barUnit(m.unit)}
    {/each}
    {#if curveFields.length}
      {#if chart.show === 'all' && curveFields.length === 1}<h3 class="measure">{fieldTitle(curveFields[0])}</h3>{/if}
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
                <td>{totals(view.tile, m.field) ? bareValue(m.field, m.total) : '–'}</td>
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
  .measure {
    margin: 16px 0 0;
    font-size: 0.9rem;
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

<script lang="ts">
  import {
    addMonth,
    calendarGrid,
    futureWeeks,
    levelScale,
    monthGrid,
    type CalendarDay,
  } from '../../lib/domain/calendar';
  import { evDay } from '../../lib/domain/stats';
  import { dayNumber, keyFromDayNumber } from '../../lib/domain/time';
  import { fmtKey, t } from '../../lib/i18n/index.svelte';
  import type { LifeEvent } from '../../lib/types';
  import { weighDay, type DayTotal, type DayWeight } from '../../lib/domain/days';

  let {
    days: totals,
    upcoming,
    todayKey,
    color,
    weight = 'count',
    measure = null,
    span = false,
    loadDay,
    describe,
    onpick,
  }: {
    /** The past entries' totals, per day, oldest first (never the entries themselves). */
    days: DayTotal[];
    /** Planned events, still to come. */
    upcoming: LifeEvent[];
    todayKey: string;
    color: string;
    /** What a day weighs: its number of events by default, the length of its periods, or a measure. */
    weight?: DayWeight;
    /** The measure the colours follow (« Distance (km) »), null for the number of events. */
    measure?: string | null;
    /** Periods: the legend says shorter / longer. */
    span?: boolean;
    /** The entries of a day (past and planned), read when the day is picked. */
    loadDay: (day: string) => Promise<LifeEvent[]>;
    /** One line about an event in the day's list. */
    describe: (e: LifeEvent) => string;
    onpick: (e: LifeEvent) => void;
  } = $props();

  const fmt = fmtKey;

  const weights = $derived(new Map(totals.map((d) => [d.day, weighDay(d, weight)])));
  const scale = $derived(levelScale(weights.values()));
  const planned = $derived(new Set(upcoming.map(evDay)));
  /** Every day weighs the same (one concert now and then): no scale to explain. */
  const flat = $derived(new Set([...weights.values()].filter((v) => v > 0)).size <= 1);

  /** Fit as many weeks as the card holds: 18px of weekday letters, then 10px squares 2px apart. */
  let width = $state(0);
  const weeks = $derived(width ? Math.max(13, Math.min(53, Math.floor((width - 18 + 2) / 12))) : 26);
  /**
   * Pages, each as wide as the grid: 0 ends with this week and the planned weeks just ahead,
   * positive pages go back in time, negative ones on to the later planned events.
   */
  let page = $state(0);
  const ahead = $derived(futureWeeks(planned, todayKey));
  const grid = $derived(calendarGrid(weights, planned, todayKey, weeks, 0, scale, page * weeks - ahead));
  const firstKey = $derived(grid.columns[0][0].key);
  const lastKey = $derived(grid.columns[grid.columns.length - 1][6].key);
  const hasOlder = $derived(page < 0 || (!!totals.length && totals[0].day < firstKey));
  const hasNewer = $derived(page > 0 || upcoming.some((e) => evDay(e) > lastKey));
  const showsToday = $derived(firstKey <= todayKey && todayKey <= lastKey);
  /** « juin – nov. 2026 », « déc. 2024 – nov. 2025 ». */
  const rangeLabel = $derived(
    fmt(
      firstKey,
      firstKey.slice(0, 4) === lastKey.slice(0, 4) ? { month: 'short' } : { month: 'short', year: 'numeric' },
    ) +
      ' – ' +
      fmt(lastKey, { month: 'short', year: 'numeric' }),
  );

  /** The month open for details, null for the overview. */
  let month = $state<string | null>(null);
  let selected = $state<string | null>(null);
  const days = $derived(month ? monthGrid(month, weights, planned, todayKey, scale) : []);
  const firstMonth = $derived(
    totals.length && totals[0].day.slice(0, 7) < todayKey.slice(0, 7)
      ? totals[0].day.slice(0, 7)
      : todayKey.slice(0, 7),
  );
  const lastMonth = $derived(
    upcoming.reduce((m, e) => (evDay(e).slice(0, 7) > m ? evDay(e).slice(0, 7) : m), todayKey.slice(0, 7)),
  );
  let dayEvents = $state.raw<LifeEvent[]>([]);
  $effect(() => {
    const day = selected;
    void totals; // read again after a change
    if (!day) {
      dayEvents = [];
      return;
    }
    let live = true;
    void loadDay(day).then((list) => {
      if (live) dayEvents = list;
    });
    return () => (live = false);
  });
  const isPlanned = (e: LifeEvent) => upcoming.some((u) => u.id === e.id);

  /** Weekday letters, Monday first. 2026-11-30 is a Monday. */
  const weekdays = $derived(
    Array.from({ length: 7 }, (_, i) => fmt(keyFromDayNumber(dayNumber('2026-11-30') + i), { weekday: 'narrow' })),
  );
  const longDay = (key: string) => fmt(key, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const label = (d: CalendarDay) => longDay(d.key) + (d.planned ? ` · ${t('stats.cal.planned')}` : '');

  function open(d: CalendarDay) {
    month = d.key.slice(0, 7);
    selected = d.key;
  }
  function move(n: number) {
    month = addMonth(month!, n);
    selected = null;
  }
</script>

<div class="cal" style:--c={color} bind:clientWidth={width}>
  {#if !month}
    <div class="row nav">
      <button
        class="icon-btn"
        disabled={!hasOlder}
        onclick={() => page++}
        aria-label={t('stats.cal.older')}
        title={t('stats.cal.older')}
      >
        ‹
      </button>
      <strong class="grow title">{rangeLabel}</strong>
      <button
        class="icon-btn"
        disabled={!hasNewer}
        onclick={() => page--}
        aria-label={t('stats.cal.newer')}
        title={t('stats.cal.newer')}
      >
        ›
      </button>
    </div>
    <p class="small muted hint">
      {t('stats.cal.range')}{#if measure}<br />{t('stats.cal.measure', { name: measure })}{/if}
    </p>
    <div class="grid" style:--cols={grid.columns.length}>
      {#each grid.months as m (m.key)}
        <span class="month" style:grid-column={m.col + 2}>{fmt(m.key, { month: 'short' })}</span>
      {/each}
      {#each [0, 2, 4, 6] as r (r)}
        <span class="wd" style:grid-row={r + 2}>{weekdays[r]}</span>
      {/each}
      {#each grid.columns as col, c (col[0].key)}
        {#each col as d, r (d.key)}
          <button
            class="sq l{d.level}"
            class:future={d.future}
            class:planned={d.planned}
            class:today={d.today}
            style:grid-column={c + 2}
            style:grid-row={r + 2}
            aria-label={label(d)}
            title={label(d)}
            onclick={() => open(d)}
          ></button>
        {/each}
      {/each}
    </div>
  {:else}
    <div class="row nav">
      <button
        class="icon-btn"
        disabled={month <= firstMonth}
        onclick={() => move(-1)}
        aria-label={t('stats.cal.prev')}
        title={t('stats.cal.prev')}
      >
        ‹
      </button>
      <strong class="grow title">{fmt(month, { month: 'long', year: 'numeric' })}</strong>
      <button
        class="icon-btn"
        disabled={month >= lastMonth}
        onclick={() => move(1)}
        aria-label={t('stats.cal.next')}
        title={t('stats.cal.next')}
      >
        ›
      </button>
    </div>
    <div class="days">
      {#each weekdays as w, i (i)}<span class="wd">{w}</span>{/each}
      {#each days as d, i (d?.key ?? 'pad' + i)}
        {#if d}
          <button
            class="day l{d.level}"
            class:future={d.future}
            class:planned={d.planned}
            class:today={d.today}
            aria-pressed={selected === d.key}
            aria-label={label(d)}
            onclick={() => (selected = d.key)}
          >
            {Number(d.key.slice(8))}
          </button>
        {:else}
          <span></span>
        {/if}
      {/each}
    </div>
  {/if}

  <div class="legend small muted">
    {#if flat}
      <span class="key first"><i class="sw l4"></i>{t('stats.cal.once')}</span>
    {:else}
      <span>{t(span ? 'stats.cal.shorter' : 'stats.cal.less')}</span>
      {#each [1, 2, 3, 4] as l (l)}<i class="sw l{l}"></i>{/each}
      <span>{t(span ? 'stats.cal.longer' : 'stats.cal.more')}</span>
    {/if}
    {#if month || showsToday}<span class="key"><i class="sw today"></i>{t('stats.cal.today')}</span>{/if}
    {#if planned.size}<span class="key"><i class="sw planned"></i>{t('stats.cal.planned')}</span>{/if}
  </div>

  {#if month}
    {#if selected}
      <div class="detail">
        <div class="small"><strong>{longDay(selected)}</strong></div>
        {#if dayEvents.length}
          <ul>
            {#each dayEvents as e (e.id)}
              <li>
                <button class="linkish ev" onclick={() => onpick(e)}>
                  {describe(e)}{#if isPlanned(e)}{' '}<span class="badge">{t('up.badge')}</span>{/if}
                </button>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="small muted">{t('stats.cal.empty')}</p>
        {/if}
      </div>
    {/if}
    <button class="linkish back" onclick={() => ((month = null), (selected = null))}>{t('stats.cal.overview')}</button>
  {/if}
</div>

<style>
  .hint {
    margin: 0 0 8px;
    text-align: center;
  }
  .grid {
    display: grid;
    grid-template-columns: 18px repeat(var(--cols), minmax(0, 1fr));
    grid-template-rows: 16px repeat(7, auto);
    gap: 2px;
  }
  .month {
    grid-row: 1;
    font-size: 11px;
    color: var(--muted);
    white-space: nowrap;
    overflow: visible;
    width: 0;
  }
  /* Height 0 so the letters never stretch their row: the squares stay evenly spaced. */
  .wd {
    grid-column: 1;
    font-size: 10px;
    color: var(--muted);
    align-self: center;
    height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .sq,
  .sw,
  .day {
    border: 0;
    padding: 0;
    margin: 0;
    font: inherit;
    color: inherit;
    background: var(--heat-0);
  }
  .sq {
    aspect-ratio: 1;
    border-radius: 3px;
    cursor: pointer;
    min-width: 0;
  }
  .l1 {
    background: color-mix(in srgb, var(--c) 30%, var(--heat-0));
  }
  .l2 {
    background: color-mix(in srgb, var(--c) 55%, var(--heat-0));
  }
  .l3 {
    background: color-mix(in srgb, var(--c) 78%, var(--heat-0));
  }
  .l4 {
    background: var(--c);
  }
  .future {
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--border);
  }
  .planned {
    background: transparent;
    box-shadow: inset 0 0 0 2px var(--c);
  }
  .today {
    outline: 2px solid var(--text);
    outline-offset: 1px;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 6px;
    margin-top: 12px;
  }
  .sw {
    display: inline-block;
    width: 11px;
    height: 11px;
    border-radius: 3px;
  }
  .legend .today {
    outline-offset: -1px;
    outline-width: 1.5px;
  }
  .key {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-left: 8px;
  }
  .key.first {
    margin-left: 0;
  }
  .nav {
    align-items: center;
    margin-bottom: 8px;
  }
  .title::first-letter {
    text-transform: uppercase;
  }
  .title {
    text-align: center;
    font-weight: 700;
    font-family: var(--font-display);
    font-size: 17px;
  }
  .days {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 4px;
  }
  .days .wd {
    grid-column: auto;
    height: auto;
    font-weight: 600;
    font-size: 11px;
    padding-bottom: 2px;
  }
  .day {
    aspect-ratio: 1;
    border-radius: 10px;
    font-weight: 600;
    font-size: 13px;
    cursor: pointer;
  }
  .day.l3,
  .day.l4 {
    color: #fff;
  }
  .day.today {
    outline-offset: -2px;
  }
  .day[aria-pressed='true'] {
    box-shadow: 0 0 0 3px var(--accent);
  }
  .day.planned[aria-pressed='true'] {
    box-shadow:
      inset 0 0 0 2px var(--c),
      0 0 0 3px var(--accent);
  }
  .detail {
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px solid var(--border);
  }
  .detail ul {
    list-style: none;
    margin: 6px 0 0;
    padding: 0;
  }
  .detail li {
    padding: 4px 0;
  }
  .linkish {
    border: 0;
    background: none;
    padding: 0;
    color: var(--accent);
    cursor: pointer;
    font: inherit;
    text-decoration: underline;
  }
  .badge {
    font-size: 0.75rem;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--surface-2);
    white-space: nowrap;
  }
  .ev {
    text-align: left;
    color: var(--text);
    text-decoration: none;
  }
  .back {
    margin-top: 10px;
  }
</style>

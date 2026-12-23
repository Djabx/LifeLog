<script lang="ts">
  import { tick, untrack } from 'svelte';
  import RouteThumb from '../components/RouteThumb.svelte';
  import EventPage from './EventPage.svelte';
  import { mainMeasure, valueText } from '../../lib/reading';
  import type { Attachment } from '../../lib/db/attachments';
  import { CHART_WINDOW, rangeLabel } from '../../lib/chart-range';
  import { acceptsManual } from '../../lib/domain/logbutton';
  import { connectorText, HAND, originOf, originsOf, type Origin } from '../../lib/origin';
  import { loadSources, lookOf } from '../../lib/sources.svelte';
  import { sync } from '../../lib/sync/sync.svelte';
  import { app, clock, pastEvents, tileDetail } from '../../lib/state.svelte';
  import {
    clockDuration,
    fmtMinuteOfDay,
    fmtTime,
    fmtDate,
    fmtDateTime,
    fmtEnd,
    fmtKey,
    fmtNumber,
    fmtRelative,
    humanDuration,
    sinceLabel,
    t,
    untilLabel,
  } from '../../lib/i18n/index.svelte';
  import { back, go, replace } from '../../lib/router.svelte';
  import { figureOf, spanFigure } from '../../lib/figure';
  import { evDay, leadPeriods, periodSeries, periodWindow } from '../../lib/domain/stats';
  import {
    daysInRange,
    fieldSummariesOfDays,
    measureSeriesOfDays,
    periodTotals,
    type DayWeight,
  } from '../../lib/domain/days';
  import { dayKey, periodKey } from '../../lib/domain/time';
  import { localOffset } from '../../lib/db/store';
  import { PALETTE, unitLabel } from '../../lib/templates';
  import { isRating, requiredFields, starsText } from '../../lib/domain/rating';
  import LineChart from '../components/LineChart.svelte';
  import { db } from '../../lib/db/client';
  import { toast } from '../../lib/state.svelte';
  import type { ChartPeriod, LifeEvent, TileField } from '../../lib/types';
  import GoalBar from '../components/GoalBar.svelte';
  import StatsCalendar from '../components/StatsCalendar.svelte';
  import BarChart from '../components/BarChart.svelte';
  import Achievements from '../components/Achievements.svelte';
  import EventDialog from '../components/EventDialog.svelte';
  import SpanBars from '../components/SpanBars.svelte';
  import { durationOf } from '../../lib/domain/span';
  import { startSpan, stopSpan } from '../../lib/spans';

  /** `eventId`: the entry being read; the tile's page waits behind, as it was. */
  let { id, eventId = null }: { id: string; eventId?: string | null } = $props();

  const tile = $derived(app.tiles.find((x) => x.id === id) ?? app.archived.find((x) => x.id === id));
  // The tile's entries stay in the worker: the page reads views without entries and day totals (ADR 0002).
  const detail = tileDetail(
    () => id,
    () => hiddenGroups,
  );
  const view = $derived(tile && detail.value ? { ...detail.value.view, tile } : null);
  const color = $derived(tile?.color ?? 'var(--accent)');

  const originOfEvent = (e: LifeEvent) => originOf(e, connectorText, lookOf);
  /** One icon badge per source that saw the entry; typed by hand is a source like the others. */
  const badges = (e: LifeEvent) =>
    originsOf(e, connectorText, lookOf).map((o) => ({
      ...o,
      label: o.label || t(o.key === HAND.key ? 'origin.hand' : 'origin.forge'),
    }));
  // The names and icons the user gave to the sources (server settings).
  $effect(() => {
    if (sync.mode === 'server' && sync.user) void loadSources();
  });

  /** Origins seen in the entries (by hand, a forge account, a calendar), when there are several. */
  const origins = $derived.by(() => {
    const seen = new Map<string, Origin & { n: number; groups: string[] }>();
    for (const g of detail.value?.origins ?? []) {
      const o = originOfEvent({ source: g.source } as LifeEvent);
      const known = seen.get(o.key);
      if (known) {
        known.n += g.n;
        known.groups.push(g.group);
      } else
        seen.set(o.key, {
          ...o,
          label: o.key === HAND.key ? t('origin.hand') : o.label || t('origin.forge'),
          n: g.n,
          groups: [g.group],
        });
    }
    return seen.size > 1 ? [...seen.values()].sort((a, b) => b.n - a.n) : [];
  });
  /** Origins switched off in the statistics. */
  let hiddenOrigins = $state<string[]>([]);
  const toggleOrigin = (key: string) =>
    (hiddenOrigins = hiddenOrigins.includes(key) ? hiddenOrigins.filter((k) => k !== key) : [...hiddenOrigins, key]);
  /**
   * Origin groups switched off (see `originGroup`), a group that arrives later included. Kept as
   * one string, so that a refresh bringing the same groups does not ask the worker again.
   */
  const hiddenKey = $derived(
    JSON.stringify(
      origins
        .filter((o) => hiddenOrigins.includes(o.key))
        .flatMap((o) => o.groups)
        .sort(),
    ),
  );
  const hiddenGroups = $derived(JSON.parse(hiddenKey) as string[]);

  /** What the statistics tab shows: the same view, without the origins switched off. */
  const sv = $derived((tile && detail.value ? { ...detail.value.stats, tile } : null) as NonNullable<typeof view>);
  /** The shown entries' totals per day: what the charts and the calendar read. */
  const days = $derived(detail.value?.days ?? []);

  let chartPeriod = $state<ChartPeriod>('week');
  /** Number of windows gone back into the past (0 = up to the current period). */
  let chartOffset = $state(0);
  $effect.pre(() => {
    if (tile?.goal_period) chartPeriod = tile.goal_period;
  });
  /** Span tiles chart hours per period; the others count events. */
  const hours = (e: LifeEvent) => durationOf(e) / 3_600_000;
  const barWeight = $derived<DayWeight>(sv?.span ? 'hours' : 'count');
  /** Up to half the chart goes to the periods ahead that hold planned events. */
  const lead = $derived(
    sv ? leadPeriods(sv.upcoming, chartPeriod, clock.now, localOffset(), Math.floor(CHART_WINDOW[chartPeriod] / 2)) : 0,
  );
  const series = $derived(
    sv
      ? periodWindow(
          periodTotals(days, chartPeriod, barWeight),
          chartPeriod,
          CHART_WINDOW[chartPeriod],
          clock.now,
          localOffset(),
          chartOffset,
          lead,
        )
      : [],
  );
  /** Planned events of the same periods, drawn on top of the bars. */
  const plannedSeries = $derived(
    sv
      ? periodSeries(
          sv.upcoming,
          chartPeriod,
          CHART_WINDOW[chartPeriod],
          clock.now,
          localOffset(),
          chartOffset,
          sv.span ? hours : undefined,
          lead,
        )
      : [],
  );
  const bars = $derived(series.map((d, i) => ({ ...d, planned: plannedSeries[i]?.count ?? 0 })));
  const seriesTotal = $derived(series.reduce((n, d) => n + d.count, 0));
  const plannedTotal = $derived(plannedSeries.reduce((n, d) => n + d.count, 0));
  /** A goal of a span tile is in minutes: « 7 h ». */
  const goalAmount = (n: number) => (sv?.span ? clockDuration(n * 60_000) : String(n));

  /** What the chart shows: the number of events, one measure, or all measures. */
  let chartShow = $state<'count' | 'all' | string>('count');
  const shownFields = $derived(
    !sv ? [] : chartShow === 'all' ? sv.fields : sv.fields.filter((f) => f.id === chartShow),
  );
  /** Curve colours: the tile's first, then the palette. */
  const lineColors = $derived([tile?.color ?? PALETTE[0], ...PALETTE.filter((c) => c !== tile?.color)]);
  const lineSeries = $derived(
    shownFields.map((f, i) => ({
      name: f.name + (f.unit ? ` (${unitLabel(f.unit)})` : ''),
      color: lineColors[i % lineColors.length],
      points: measureSeriesOfDays(
        days,
        f.id,
        chartPeriod,
        series.map((d) => d.key),
      ),
    })),
  );
  /** Average, min, max and total of each measure over the displayed range. */
  const rangeSummaries = $derived(
    sv && series.length
      ? fieldSummariesOfDays(sv.fields, daysInRange(days, chartPeriod, series[0].key, series[series.length - 1].key))
      : [],
  );
  /** There are events left before the displayed window. */
  const hasOlder = $derived(
    chartOffset < 0 || (!!series.length && !!days.length && periodKey(days[0].day, chartPeriod) < series[0].key),
  );
  /** Later periods: back towards today, or ahead to the planned events. */
  const hasNewer = $derived(
    chartOffset > 0 ||
      (!!sv &&
        !!series.length &&
        sv.upcoming.some((e) => periodKey(evDay(e), chartPeriod) > series[series.length - 1].key)),
  );
  function setPeriod(p: ChartPeriod) {
    chartPeriod = p;
    chartOffset = 0;
  }
  /** The calendar follows the measure picked for the chart; « all measures » keeps the count. */
  const calField = $derived(sv?.fields.find((f) => f.id === chartShow) ?? null);
  const calWeight = $derived<DayWeight>(calField ? { field: calField.id } : sv?.span ? 'hours' : 'count');

  /** One line about an event in the calendar's day list: when, how long, its measures and note. */
  function eventLine(e: LifeEvent): string {
    const start = Date.parse(e.occurred_at);
    const when = e.ended_at
      ? `${fmtTime(start)} → ${fmtTime(Date.parse(e.ended_at))} · ${clockDuration(durationOf(e))}`
      : fmtTime(start);
    return [when, measureText(e), e.note].filter(Boolean).join(' · ');
  }
  let shown = $state(10);
  /** The journal: the newest past entries, one more than shown to know whether there are more. */
  const journal = pastEvents(
    () => id,
    () => shown + 1,
    () => hiddenGroups,
  );
  const history = $derived(journal.value);
  /** Journal first: what is coming and what just happened, then the statistics. */
  let tab = $state<'journal' | 'stats' | 'achievements'>('journal');
  /** The entry dialog opens on « planned » (the hero's Plan button). */
  let planning = $state(false);
  /** The entry dialog ends the running period now (span tiles with measures). */
  let stopping = $state(false);
  /** How many files each shown entry carries. */
  let attachCounts = $state<Record<string, number>>({});
  /** The route of the shown entries that have one, opened from the journal. */
  let traces = $state.raw<Record<string, Attachment>>({});
  $effect(() => {
    void app.rev;
    const ids = [...(view?.upcoming ?? []), ...history.slice(0, shown)].map((e) => e.id);
    void db.call('attachmentCounts', ids).then((c) => (attachCounts = c));
    void db.call('attachmentTraces', ids).then((c) => (traces = c));
  });
  /**
   * A tile whose entries have something to read (measures, a length, a route) opens them on a
   * reading page; the others (a coffee) keep the entry form one tap away.
   */
  const readable = $derived(!!view && (view.fields.length > 0 || !!view.span || Object.keys(traces).length > 0));
  /** Where the journal was scrolled, and whether a page of ours is behind the reading page. */
  let scroll = 0;
  let opened = false;
  function openEvent(e: LifeEvent) {
    const running = !!view?.span && !e.ended_at;
    if (!readable || running || todoIds.has(e.id) || Date.parse(e.ended_at ?? e.occurred_at) > clock.now) {
      editing = e;
      return;
    }
    scroll = window.scrollY;
    opened = true;
    go(`t/${id}/e/${e.id}`);
  }
  function closeEvent() {
    if (opened) back();
    else replace(`t/${id}`);
    opened = false;
  }
  $effect(() => {
    if (eventId || !untrack(() => scroll)) return;
    void tick().then(() => {
      window.scrollTo(0, scroll);
      scroll = 0;
    });
  });

  /** The journal by month, newest first, with each month's totals (all its entries, not only the shown ones). */
  const months = $derived.by(() => {
    // Entries follow each other in absolute time, months in each entry's own time zone: a month met again is reused.
    const out = new Map<string, { key: string; events: LifeEvent[]; totals: string }>();
    for (const e of history.slice(0, shown)) {
      const key = periodKey(evDay(e), 'month');
      if (!out.has(key)) out.set(key, { key, events: [], totals: monthTotals(key) });
      out.get(key)!.events.push(e);
    }
    return [...out.values()];
  });
  function monthTotals(key: string): string {
    const inMonth = daysInRange(days, 'month', key, key);
    const n = inMonth.reduce((s, d) => s + d.count, 0);
    // Only a distance adds up without thinking; a sum of heart rates means nothing.
    const km = view?.fields.find((f) => f.unit === 'km');
    const total = km ? fieldSummariesOfDays([km], inMonth)[0].total : 0;
    return [
      t(n === 1 ? 'read.count.one' : 'read.count', { n }),
      total ? valueText(km!, Math.round(total * 10) / 10) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }
  const headline = $derived(view ? mainMeasure(view.fields, !!view.span) : null);

  const todoIds = $derived(new Set(view?.todo.map((e) => e.id) ?? []));
  let allAch = $state(false);
  /** Achievements obtained + the next 3 of each family. */
  const visibleAch = $derived.by(() => {
    if (!view) return [];
    const next = new Map<string, number>();
    return view.achievements.filter((a) => {
      if (a.unlocked) return true;
      const n = next.get(a.kind) ?? 0;
      next.set(a.kind, n + 1);
      return n < 1;
    });
  });
  let editing = $state<LifeEvent | null | undefined>(undefined);

  function periodLabel(key: string): string {
    if (chartPeriod === 'year') return key;
    if (chartPeriod === 'month') return fmtKey(key, { month: 'short' });
    return fmtKey(key, { day: 'numeric', month: 'numeric' });
  }

  function plan() {
    planning = true;
    editing = null;
  }

  async function quickLog() {
    if (!tile) return;
    if (view?.span) {
      if (view.running && requiredFields(view.fields).length) {
        stopping = true;
        editing = view.running;
      } else if (view.running) await stopSpan(tile, view.running);
      else await startSpan(tile);
      return;
    }
    if (view && requiredFields(view.fields).length) {
      planning = false;
      editing = null;
      return;
    }
    const ev = await db.write('saveEvent', { tile_id: tile.id });
    toast(t('dash.logged', { name: tile.name }), {
      icon: tile.icon ?? undefined,
      action: { label: t('common.undo'), run: () => void db.write('deleteEvent', ev.id) },
    });
  }

  /** The measures of an entry on one line, but the one already shown large. */
  function measureText(e: LifeEvent, but: TileField | null = null): string {
    if (!view || !e.measures) return '';
    return view.fields
      .filter((f) => e.measures?.[f.id] !== undefined && f.id !== but?.id)
      .map((f) => (isRating(f) ? '' : `${f.name} `) + valueText(f, e.measures![f.id]))
      .join(' · ');
  }
</script>

<!-- The sources of the entries as switches: what is switched off leaves the journal and the statistics. -->
{#snippet sourceFilter()}
  {#if origins.length}
    <div class="origins" role="group" aria-label={t('origin.filter')}>
      {#each origins as o (o.key)}
        <button
          class="origin"
          class:off={hiddenOrigins.includes(o.key)}
          aria-pressed={!hiddenOrigins.includes(o.key)}
          onclick={() => toggleOrigin(o.key)}
        >
          {o.icon}
          {o.label} <span class="muted">{o.n}</span>
        </button>
      {/each}
    </div>
  {/if}
{/snippet}

<!-- One entry of the journal. With a route: its shape, and the main figure large. -->
{#snippet entry(e: LifeEvent)}
  {@const trace = traces[e.id]}
  {@const big = trace && headline ? headline.of(e) : null}
  <button class="ev" class:routed={!!trace} onclick={() => openEvent(e)}>
    {#if trace}<RouteThumb file={trace} />{/if}
    <span class="lines">
      <span>
        {fmtDateTime(e.occurred_at)}{#if e.ended_at}{' → '}{fmtEnd(e.occurred_at, e.ended_at)} ·
          <b>{clockDuration(durationOf(e))}</b>{/if}{#if todoIds.has(e.id)}{' '}<span class="badge todo">
            ✍️ {t('todo.badge')}
          </span>{/if}{#if attachCounts[e.id]}{' '}<span
            class="badge"
            role="img"
            aria-label={t('attach.badge', { n: attachCounts[e.id] })}
          >
            📎 {attachCounts[e.id]}
          </span>{/if}{#each badges(e) as o, i (o.key + i)}{' '}<span
            class="badge cal"
            role="img"
            title={o.label}
            aria-label={o.label}
          >
            {o.icon}
          </span>{/each}
      </span>
      {#if big !== null}<span class="main">{headline!.text(big)}</span>{/if}
      {#if measureText(e, big !== null ? headline!.field : null)}<span class="small">
          {measureText(e, big !== null ? headline!.field : null)}
        </span>{/if}
      {#if e.note}<span class="small muted">{e.note}</span>{/if}
    </span>
  </button>
{/snippet}

{#if !tile || !view}
  <div class="page">
    <header class="topbar"><button class="icon-btn" onclick={back} aria-label={t('common.back')}>←</button></header>
    <p class="muted">{app.ready && !tile ? '404' : t('common.loading')}</p>
  </div>
{:else}
  {#if eventId}
    <div style:--c={color}>
      <EventPage
        {tile}
        fields={view.fields}
        id={eventId}
        {days}
        hide={hiddenGroups}
        onedit={(e) => (editing = e)}
        onback={closeEvent}
      />
    </div>
  {/if}
  <div class="page" style:--c={color} style:display={eventId ? 'none' : null}>
    <header class="topbar">
      <button class="icon-btn" onclick={back} aria-label={t('common.back')}>←</button>
      <h1>{tile.icon ?? ''} {tile.name}</h1>
      <button
        class="icon-btn"
        onclick={() => go(`t/${tile.id}/edit`)}
        aria-label={t('common.edit')}
        title={t('common.edit')}
      >
        ✏️
      </button>
    </header>

    <section class="hero">
      {#if view.span}
        {@const sf = spanFigure(view, clock.now)}
        {#if sf.live}<div class="live"><span class="dot" aria-hidden="true"></span>{sf.live}</div>{/if}
        <div class="big">{sf.big}</div>
        {#if sf.sub}<div class="muted">{sf.sub}</div>{/if}
        {#if sf.bar !== undefined}<div
            class="runbar"
            role="progressbar"
            aria-valuemin="0"
            aria-valuemax="100"
            aria-valuenow={Math.round(sf.bar * 100)}
          >
            <span style:width="{sf.bar * 100}%"></span>
          </div>{/if}
      {:else}
        {@const fig = figureOf(view, view.display, clock.now, 'wide')}
        <div class="big" class:lapsed={fig.lapsed}>{fig.big}</div>
        {#if fig.sub}<div class="muted" class:lapsed={fig.lapsed}>{fig.sub}</div>{/if}
      {/if}
      {#if acceptsManual(tile)}
        <div class="hero-actions">
          <button class="btn primary log" onclick={quickLog}>
            {#if view.span}{view.running ? '⏹' : '▶'} {view.running ? t('span.stop') : t('span.start')}{:else}{t(
                'dash.log',
              )}{/if}
          </button>
          <button class="btn plan" onclick={plan}>📅 {t('up.plan')}</button>
        </div>
      {/if}
    </section>

    <div class="segmented tabs">
      <button aria-pressed={tab === 'journal'} onclick={() => (tab = 'journal')}>{t('tab.journal')}</button>
      <button aria-pressed={tab === 'stats'} onclick={() => (tab = 'stats')}>{t('tab.stats')}</button>
      {#if view.achievements.length}
        <button aria-pressed={tab === 'achievements'} onclick={() => (tab = 'achievements')}>
          {t('tab.achievements')}
        </button>
      {/if}
    </div>

    {#if tab === 'journal'}
      {@render sourceFilter()}
      {#if view.upcoming.length}
        <section class="section">
          <h2>{t('up.title')}</h2>
          <ul class="list card upcoming" style="padding:0 16px">
            {#each view.upcoming as e (e.id)}
              <li>
                <button class="ev" onclick={() => (editing = e)}>
                  <span class="until">
                    📅 {untilLabel(Date.parse(e.occurred_at), clock.now)}
                    <span class="badge">{t('up.badge')}</span>{#if attachCounts[e.id]}{' '}<span
                        class="badge"
                        role="img"
                        aria-label={t('attach.badge', { n: attachCounts[e.id] })}
                      >
                        📎 {attachCounts[e.id]}
                      </span>{/if}{#each badges(e) as o, i (o.key + i)}{' '}<span
                        class="badge cal"
                        role="img"
                        title={o.label}
                        aria-label={o.label}
                      >
                        {o.icon}
                      </span>{/each}
                  </span>
                  <span class="small">
                    {fmtDateTime(e.occurred_at)}{#if e.ended_at}{' → '}{fmtEnd(e.occurred_at, e.ended_at)} · {clockDuration(
                        durationOf(e),
                      )}{/if}
                  </span>
                  {#if measureText(e)}<span class="small">{measureText(e)}</span>{/if}
                  {#if e.note}<span class="small muted">{e.note}</span>{/if}
                </button>
              </li>
            {/each}
          </ul>
        </section>
      {/if}

      <section class="section">
        <h2>{t('detail.recent')}</h2>
        {#if view.running}
          <ul class="list card running" style="padding:0 16px;margin-bottom:8px">
            <li>
              <button class="ev" onclick={() => (editing = view.running)}>
                <span>
                  {fmtDateTime(view.running.occurred_at)}{#if view.running.ended_at}{' → '}{fmtEnd(
                      view.running.occurred_at,
                      view.running.ended_at,
                    )} <span class="badge">{t('span.endPlanned')}</span>{:else}
                    → … <span class="badge">{t('span.runningShort')}</span>{/if}
                </span>
              </button>
            </li>
          </ul>
        {/if}
        {#if history.length === 0 && !view.running}
          <p class="muted">{t('detail.noEvents')}</p>
        {:else}
          {#if readable}
            {#each months as m (m.key)}
              <div class="month">
                <h3>{fmtKey(m.key, { month: 'long', year: 'numeric' })}</h3>
                <span class="small muted">{m.totals}</span>
              </div>
              <ul class="list card" style="padding:0 16px">
                {#each m.events as e (e.id)}<li>{@render entry(e)}</li>{/each}
              </ul>
            {/each}
          {:else}
            <ul class="list card" style="padding:0 16px">
              {#each history.slice(0, shown) as e (e.id)}<li>{@render entry(e)}</li>{/each}
            </ul>
          {/if}
          {#if history.length > shown}
            <button class="btn" style="margin-top:8px" onclick={() => (shown += 50)}>{t('detail.more')}</button>
          {/if}
        {/if}
      </section>
    {:else if tab === 'stats'}
      {@render sourceFilter()}

      {#if sv.span}
        {#if sv.span.recent.length}
          <section class="section">
            <h2>{t('span.recent', { n: sv.span.recent.length })}</h2>
            <div class="card"><SpanBars bars={sv.span.recent} {color} onpick={(b) => openEvent(b.event)} /></div>
          </section>
        {/if}
        <section class="section">
          <div class="stats-grid">
            <div class="stat">
              <div class="label">{t('span.avgLen')}</div>
              <div class="value">{sv.span.avgMs !== null ? clockDuration(sv.span.avgMs) : '–'}</div>
            </div>
            <div class="stat">
              <div class="label">{t('span.longest')}</div>
              <div class="value">{sv.span.longestMs ? clockDuration(sv.span.longestMs) : '–'}</div>
            </div>
            <div class="stat">
              <div class="label">{t('span.avgStart')}</div>
              <div class="value">{sv.span.avgStart !== null ? fmtMinuteOfDay(sv.span.avgStart) : '–'}</div>
            </div>
            <div class="stat">
              <div class="label">{t('span.avgEnd')}</div>
              <div class="value">{sv.span.avgEnd !== null ? fmtMinuteOfDay(sv.span.avgEnd) : '–'}</div>
            </div>
            <div class="stat">
              <div class="label">{t('detail.total')}</div>
              <div class="value">{sv.stats.count}</div>
            </div>
            <div class="stat">
              <div class="label">{t('detail.streak')}</div>
              <div class="value">{t('detail.days', { n: sv.stats.currentStreak })}</div>
            </div>
          </div>
        </section>
      {:else}
        <section class="section">
          <div class="stats-grid">
            {#if tile.display_mode === 'abstinence' && sv.stats.longestGap}
              <div class="stat">
                <div class="label">{t('detail.record')}</div>
                <div class="value">{humanDuration(sv.stats.longestGap.from, sv.stats.longestGap.to)}</div>
              </div>
            {/if}
            <div class="stat">
              <div class="label">{t('detail.total')}</div>
              <div class="value">{sv.stats.count}</div>
            </div>
            <div class="stat">
              <div class="label">{t('detail.thisWeek')}</div>
              <div class="value">{sv.stats.thisWeek}</div>
            </div>
            <div class="stat">
              <div class="label">{t('detail.thisMonth')}</div>
              <div class="value">{sv.stats.thisMonth}</div>
            </div>
            <div class="stat">
              <div class="label">{t('detail.thisYear')}</div>
              <div class="value">{sv.stats.thisYear}</div>
            </div>
            <div class="stat">
              <div class="label">{t('detail.streak')}</div>
              <div class="value">{t('detail.days', { n: sv.stats.currentStreak })}</div>
            </div>
            <div class="stat">
              <div class="label">{t('detail.bestStreak')}</div>
              <div class="value">{t('detail.days', { n: sv.stats.longestStreak })}</div>
            </div>
          </div>
        </section>
      {/if}

      {#if sv.goal}
        <section class="section">
          <h2>{t('detail.goal')}</h2>
          <div class="card">
            <strong>
              {t(sv.goal.kind === 'max' ? 'detail.goal.max' : 'detail.goal.min', {
                n: goalAmount(sv.goal.target),
                period: t(`period.${sv.goal.period}`),
              })}
            </strong>
            <GoalBar goal={sv.goal} />
            <p class="small muted" style="margin:8px 0 0">
              {t('detail.goal.streak', { n: sv.goal.streak, best: sv.goal.bestStreak })}
            </p>
          </div>
        </section>
      {/if}

      <section class="section">
        <div class="row" style="justify-content:space-between">
          <h2 class="h2" style="margin:0">{t('detail.chart', { period: t(`period.${chartPeriod}`) })}</h2>
          <div class="segmented">
            {#each ['day', 'week', 'month', 'year'] as const as p (p)}
              <button aria-pressed={chartPeriod === p} onclick={() => setPeriod(p)}>{t(`period.${p}`)}</button>
            {/each}
          </div>
        </div>
        {#if sv.fields.length}
          <div class="segmented show" role="group" aria-label={t('detail.chart.show')}>
            <button aria-pressed={chartShow === 'count'} onclick={() => (chartShow = 'count')}>
              {t('detail.chart.count')}
            </button>
            {#each sv.fields as f (f.id)}
              <button aria-pressed={chartShow === f.id} onclick={() => (chartShow = f.id)}>{f.name}</button>
            {/each}
            {#if sv.fields.length > 1}
              <button aria-pressed={chartShow === 'all'} onclick={() => (chartShow = 'all')}>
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
              onclick={() => chartOffset++}
              aria-label={t('detail.chart.older')}
              title={t('detail.chart.older')}
            >
              ‹
            </button>
            <div class="grow range">
              <div>{series.length ? rangeLabel(series[0].key, series[series.length - 1].key, chartPeriod) : ''}</div>
              <div class="small muted">
                {sv.span
                  ? t('span.total', { d: clockDuration(seriesTotal * 3_600_000) })
                  : t('detail.chart.total', { n: seriesTotal })}{#if plannedTotal}{' · '}{sv.span
                    ? t('span.planned', { d: clockDuration(plannedTotal * 3_600_000) })
                    : t('detail.chart.planned', { n: plannedTotal })}{/if}
              </div>
              {#if chartOffset !== 0}
                <button class="linkish small" onclick={() => (chartOffset = 0)}>{t('detail.chart.latest')}</button>
              {/if}
            </div>
            <button
              class="icon-btn"
              disabled={!hasNewer}
              onclick={() => chartOffset--}
              aria-label={t('detail.chart.newer')}
              title={t('detail.chart.newer')}
            >
              ›
            </button>
          </div>
          {#if chartShow === 'count' || !lineSeries.length}
            <BarChart
              data={bars}
              {color}
              target={sv.goal?.period === chartPeriod ? (sv.span ? sv.goal.target / 60 : sv.goal.target) : null}
              labelOf={periodLabel}
              fmt={sv.span ? (n) => fmtNumber(n, n < 10 ? 1 : 0) : String}
            />
          {:else}
            <LineChart series={lineSeries} labelOf={periodLabel} fmt={(n) => fmtNumber(n, 1)} />
            <p class="small muted" style="margin:4px 0 0;text-align:center">
              {t('detail.chart.avgHint', { period: t(`period.${chartPeriod}`) })}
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
                    <th scope="row">{m.field.name}{m.field.unit ? ` (${unitLabel(m.field.unit)})` : ''}</th>
                    {#if m.count}
                      <td>{fmtNumber(m.average ?? 0, 1)}</td>
                      <td>{fmtNumber(m.min ?? 0)} – {fmtNumber(m.max ?? 0)}</td>
                      <td>{fmtNumber(m.total)}</td>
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
            loadDay={(day) => db.call('dayEvents', id, day, [...hiddenGroups])}
            upcoming={sv.upcoming}
            todayKey={dayKey(clock.now, localOffset())}
            {color}
            weight={calWeight}
            measure={calField ? calField.name + (calField.unit ? ` (${unitLabel(calField.unit)})` : '') : null}
            span={!!sv.span && !calField}
            describe={eventLine}
            onpick={openEvent}
          />
        </div>
      </section>
    {:else}
      <section class="section">
        <Achievements list={allAch ? view.achievements : visibleAch} />
        {#if !allAch && visibleAch.length < view.achievements.length}
          <button class="btn small" style="margin-top:8px" onclick={() => (allAch = true)}>{t('detail.more')}</button>
        {/if}
      </section>
    {/if}

    <p class="small muted">{fmtDate(tile.created_at)}</p>
  </div>

  {#if editing !== undefined}
    <EventDialog
      {tile}
      fields={view.fields}
      event={editing}
      mode={planning ? 'plan' : stopping ? 'stop' : 'done'}
      typical={view.span?.avgMs ?? undefined}
      usualStart={view.span?.avgStart ?? null}
      onclose={() => ((editing = undefined), (planning = false), (stopping = false))}
    />
  {/if}
{/if}

<style>
  .month {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
    margin: 14px 0 6px;
  }
  .month h3 {
    margin: 0;
    font-size: 1rem;
  }
  .month h3::first-letter {
    text-transform: uppercase;
  }
  .ev.routed {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .lines {
    display: grid;
    gap: 2px;
    min-width: 0;
  }
  .main {
    font-family: var(--font-display);
    font-size: 1.35rem;
    font-weight: 700;
    line-height: 1.15;
  }
  .origins {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 10px;
  }
  .origin {
    border: 1px solid var(--border, currentColor);
    border-radius: 999px;
    padding: 3px 10px;
    font: inherit;
    font-size: 0.85rem;
    background: var(--surface);
    color: inherit;
    cursor: pointer;
  }
  .origin.off {
    opacity: 0.45;
    text-decoration: line-through;
  }
  .h2 {
    font-size: 1.05rem;
    font-weight: 700;
  }
  .hero {
    display: grid;
    gap: 4px;
    padding: 18px;
    border-radius: var(--radius);
    background: color-mix(in srgb, var(--c) 16%, var(--surface));
  }
  .lapsed {
    color: var(--bad);
  }
  .big {
    font-family: var(--font-display);
    font-size: 2.4rem;
    font-weight: 800;
    line-height: 1.05;
    letter-spacing: -0.02em;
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
  .live {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-weight: 700;
    color: color-mix(in srgb, var(--c) 70%, var(--text));
  }
  .runbar {
    height: 8px;
    border-radius: 4px;
    margin: 10px 0 4px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    overflow: hidden;
  }
  .runbar > span {
    display: block;
    height: 100%;
    border-radius: 4px;
    background: var(--c);
  }
  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--c);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--c) 25%, transparent);
  }
  .running {
    border: 1px dashed color-mix(in srgb, var(--c) 55%, transparent);
  }
  .hero-actions {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    margin-top: 10px;
  }
  .plan {
    background: var(--surface);
  }
  .tabs {
    margin-top: 16px;
  }
  .badge {
    font-size: 0.75rem;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--surface-2);
    white-space: nowrap;
  }
  .badge.todo {
    background: #fff4d6;
    color: #5c3d00;
  }
  .badge.cal {
    background: color-mix(in srgb, #0090ff 15%, var(--surface));
    color: #0a6dc2;
  }
  .log {
    justify-self: start;
    min-width: 120px;
    font-family: var(--font-display);
    font-size: 1.15rem;
    background: var(--c);
    border-color: var(--c);
    color: #fff;
    color: lch(from var(--c) calc((68 - l) * 100) 0 0);
  }
  .upcoming {
    border: 1px dashed color-mix(in srgb, var(--c) 55%, transparent);
  }
  .upcoming .until {
    font-weight: 700;
  }
  .ev {
    display: grid;
    gap: 2px;
    width: 100%;
    text-align: left;
    padding: 10px 0;
    border: 0;
    background: none;
    cursor: pointer;
  }
</style>

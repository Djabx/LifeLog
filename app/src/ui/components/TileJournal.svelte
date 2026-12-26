<script lang="ts">
  import RouteThumb from './RouteThumb.svelte';
  import { mainMeasure, valueText, measureText } from '../../lib/reading';
  import type { Attachment } from '../../lib/db/attachments';
  import { connectorText, HAND, originsOf } from '../../lib/origin';
  import { lookOf } from '../../lib/sources.svelte';
  import { clock } from '../../lib/state.svelte';
  import { clockDuration, fmtDateTime, fmtEnd, fmtKey, t, untilLabel } from '../../lib/i18n/index.svelte';
  import { evDay } from '../../lib/domain/stats';
  import { daysInRange, fieldSummariesOfDays, type DayTotal } from '../../lib/domain/days';
  import { periodKey } from '../../lib/domain/time';
  import type { LifeEvent } from '../../lib/types';
  import { durationOf } from '../../lib/domain/span';
  import type { TileView } from '../../lib/domain/view';

  /** The journal tab of a tile: what is coming, what runs, then the past entries, newest first. */
  let {
    view,
    days,
    history,
    readable,
    todoIds,
    attachCounts,
    traces,
    shown = $bindable(),
    onedit,
    onopen,
  }: {
    view: TileView;
    /** The entries' totals per day, for the totals of the months. */
    days: DayTotal[];
    /** The newest past entries, one more than `shown` when there are more. */
    history: LifeEvent[];
    /** The entries open on a reading page, and the list is cut by month. */
    readable: boolean;
    /** Entries still missing their measures. */
    todoIds: Set<string>;
    /** How many files each shown entry carries. */
    attachCounts: Record<string, number>;
    /** The route of the shown entries that have one. */
    traces: Record<string, Attachment>;
    shown: number;
    onedit: (e: LifeEvent) => void;
    onopen: (e: LifeEvent) => void;
  } = $props();

  /** One icon badge per source that saw the entry; typed by hand is a source like the others. */
  const badges = (e: LifeEvent) =>
    originsOf(e, connectorText, lookOf).map((o) => ({
      ...o,
      label: o.label || t(o.key === HAND.key ? 'origin.hand' : 'origin.forge'),
    }));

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
    const km = view.fields.find((f) => f.unit === 'km');
    const total = km ? fieldSummariesOfDays([km], inMonth)[0].total : 0;
    return [
      t(n === 1 ? 'read.count.one' : 'read.count', { n }),
      total ? valueText(km!, Math.round(total * 10) / 10) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }
  const headline = $derived(mainMeasure(view.fields, !!view.span));
</script>

<!-- One entry of the journal. With a route: its shape, and the main figure large. -->
{#snippet entry(e: LifeEvent)}
  {const trace = $derived(traces[e.id])}
  {const big = $derived(trace && headline ? headline.of(e) : null)}
  <button class={['ev', { routed: !!trace }]} data-event={e.id} onclick={() => onopen(e)}>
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
      {#if measureText(view.fields, e, big !== null ? headline!.field : null)}<span class="small">
          {measureText(view.fields, e, big !== null ? headline!.field : null)}
        </span>{/if}
      {#if e.note}<span class="small muted">{e.note}</span>{/if}
    </span>
  </button>
{/snippet}

{#if view.upcoming.length}
  <section class="section">
    <h2>{t('up.title')}</h2>
    <ul class="list card upcoming" style="padding:0 16px">
      {#each view.upcoming as e (e.id)}
        <li>
          <button class="ev" onclick={() => onedit(e)}>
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
            {#if measureText(view.fields, e)}<span class="small">{measureText(view.fields, e)}</span>{/if}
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
        <button class="ev" onclick={() => onedit(view.running!)}>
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
  .running {
    border: 1px dashed color-mix(in srgb, var(--c) 55%, transparent);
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

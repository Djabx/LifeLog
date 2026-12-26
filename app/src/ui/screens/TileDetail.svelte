<script lang="ts">
  import { tick } from 'svelte';
  import EventPage from './EventPage.svelte';
  import type { Attachment } from '../../lib/db/attachments';
  import { parseDisplay } from '../../lib/domain/display';
  import { acceptsManual } from '../../lib/domain/logbutton';
  import { connectorText, HAND, originOf, type Origin } from '../../lib/origin';
  import { loadSources, lookOf } from '../../lib/sources.svelte';
  import { sync } from '../../lib/sync/sync.svelte';
  import { app, clock, pastEvents, tileDetail } from '../../lib/state.svelte';
  import { fmtDate, t } from '../../lib/i18n/index.svelte';
  import { back, go, replace } from '../../lib/router.svelte';
  import { figureOf, spanFigure } from '../../lib/figure';
  import { requiredFields } from '../../lib/domain/rating';
  import { db } from '../../lib/db/client';
  import { homeSearch } from '../../lib/home-search.svelte';
  import { toast } from '../../lib/state.svelte';
  import type { LifeEvent } from '../../lib/types';
  import Achievements from '../components/Achievements.svelte';
  import EventDialog from '../components/EventDialog.svelte';
  import { startSpan, stopSpan } from '../../lib/spans';
  import TileJournal from '../components/TileJournal.svelte';
  import TileStats, { type ChartView } from '../components/TileStats.svelte';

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

  // The names and icons the user gave to the sources (server settings).
  $effect(() => {
    if (sync.mode === 'server' && sync.user) void loadSources();
  });

  /** Origins seen in the entries (by hand, a forge account, a calendar), when there are several. */
  const origins = $derived.by(() => {
    const seen = new Map<string, Origin & { n: number; groups: string[] }>();
    for (const g of detail.value?.origins ?? []) {
      const o = originOf({ source: g.source } as LifeEvent, connectorText, lookOf);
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

  /** What the statistics show, kept here so that it survives a change of tab. */
  let chart = $state<ChartView>({ period: 'week', offset: 0, show: 'count' });
  /** The tab opens on the goal's period and on the measure the tile shows; then the user's choice stays. */
  let chartOf = '';
  $effect.pre(() => {
    if (!tile || chartOf === tile.id) return;
    chartOf = tile.id;
    const d = parseDisplay(tile.display);
    chart = { period: tile.goal_period ?? d?.period ?? 'week', offset: 0, show: d?.field ?? 'count' };
  });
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
  // An event found by the home search: « back » returns to the results.
  $effect.pre(() => {
    if (eventId && homeSearch.opened?.id === eventId) opened = true;
  });
  /** The entry opened and what had the focus then: the focus goes back there. */
  let from: { id: string; at: Element | null } | null = null;
  function openEvent(e: LifeEvent) {
    const running = !!view?.span && !e.ended_at;
    if (!readable || running || todoIds.has(e.id) || Date.parse(e.ended_at ?? e.occurred_at) > clock.now) {
      editing = e;
      return;
    }
    scroll = window.scrollY;
    opened = true;
    from = { id: e.id, at: document.activeElement };
    go(`t/${id}/e/${e.id}`);
  }
  function closeEvent() {
    if (opened) back();
    else replace(`t/${id}`);
    opened = false;
  }
  $effect(() => {
    if (eventId || !from) return;
    const { id: read, at } = from;
    from = null;
    void tick().then(() => {
      window.scrollTo(0, scroll);
      // Safari does not focus a button on tap: the journal's row is found by its entry.
      const row = document.querySelector<HTMLElement>(`[data-event="${read}"]`);
      (row ?? (at instanceof HTMLElement ? at : null))?.focus({ preventScroll: true });
    });
  });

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
</script>

<!-- The sources of the entries as switches: what is switched off leaves the journal and the statistics. -->
{#snippet sourceFilter()}
  {#if origins.length}
    <div class="origins" role="group" aria-label={t('origin.filter')}>
      {#each origins as o (o.key)}
        <button
          class={['origin', { off: hiddenOrigins.includes(o.key) }]}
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
        {const sf = $derived(spanFigure(view, clock.now))}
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
        {const fig = $derived(figureOf(view, view.display, clock.now, 'wide'))}
        <div class={['big', { lapsed: fig.lapsed }]}>{fig.big}</div>
        {#if fig.sub}<div class={['muted', { lapsed: fig.lapsed }]}>{fig.sub}</div>{/if}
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

    {#if tab !== 'achievements'}{@render sourceFilter()}{/if}
    {#if tab === 'journal'}
      <TileJournal
        {view}
        {days}
        {history}
        {readable}
        {todoIds}
        {attachCounts}
        {traces}
        bind:shown
        onedit={(e) => (editing = e)}
        onopen={openEvent}
      />
    {:else if tab === 'stats'}
      <TileStats
        view={sv}
        {days}
        {color}
        bind:chart
        loadDay={(day) => db.call('dayEvents', id, day, [...hiddenGroups])}
        onopen={openEvent}
      />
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
  .origins {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 10px;
  }
  .origin {
    border: 1px solid var(--border, currentColor);
    border-radius: 999px;
    min-height: 44px;
    padding: 3px 12px;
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
</style>

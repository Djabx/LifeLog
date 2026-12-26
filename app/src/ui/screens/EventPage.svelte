<script lang="ts">
  import { tick } from 'svelte';
  import { daysInRange, fieldSummariesOfDays, type DayTotal } from '../../lib/domain/days';
  import { durationOf, isSpan } from '../../lib/domain/span';
  import { evDay } from '../../lib/domain/stats';
  import { periodKey } from '../../lib/domain/time';
  import { downloadAttachment } from '../../lib/attach';
  import { clockDuration, fmtEnd, fmtKey, fmtNumber, fmtTime, t } from '../../lib/i18n/index.svelte';
  import { mainMeasure, speedOf, valueText } from '../../lib/reading';
  import { sourceOf } from '../../lib/connectors/registry';
  import { connectorText, HAND, originsOf } from '../../lib/origin';
  import { lookOf } from '../../lib/sources.svelte';
  import { replace } from '../../lib/router.svelte';
  import { eventReading } from '../../lib/state.svelte';
  import type { LifeEvent, Tile, TileField } from '../../lib/types';
  import TraceHero from '../components/TraceHero.svelte';

  /** One entry of the journal, to read: its route, its figures, its note, and its neighbours one swipe away. */
  let {
    tile,
    fields,
    id,
    days,
    hide,
    onedit,
    onback,
  }: {
    tile: Tile;
    fields: TileField[];
    id: string;
    days: DayTotal[];
    /** Origin groups switched off in the journal: left out here too. */
    hide: string[];
    onedit: (e: LifeEvent) => void;
    onback: () => void;
  } = $props();

  const reading = eventReading(() => [tile.id, id, hide]);
  const page = $derived(reading.value ?? null);
  const event = $derived(page ? page.events[page.at] : null);
  const older = $derived(page?.events[page.at - 1] ?? null);
  const newer = $derived(page?.events[page.at + 1] ?? null);
  // Deleted, or a link that no longer leads anywhere: back to the journal.
  $effect(() => {
    if (reading.loaded && reading.value === null) onback();
  });

  let heading = $state<HTMLElement>();
  let read: string | null = null;
  /**
   * The focus goes to the title of the entry opened. Moving to a neighbour leaves it on the button
   * pressed (the title says the new date by itself), unless that button is now disabled.
   */
  $effect(() => {
    const now = event?.id;
    if (!now || now === read) return;
    const first = read === null;
    read = now;
    void tick().then(() => {
      const at = document.activeElement;
      if (first || !at || at === document.body || at.matches(':disabled')) heading?.focus({ preventScroll: true });
    });
  });

  const show = (e: LifeEvent | null) => e && replace(`t/${tile.id}/e/${e.id}`);
  const short = (e: LifeEvent) => fmtKey(evDay(e), { weekday: 'short', day: 'numeric', month: 'short' });
  const title = (e: LifeEvent) => {
    const s = fmtKey(evDay(e), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    return s.charAt(0).toUpperCase() + s.slice(1);
  };

  const badges = $derived(
    event
      ? originsOf(event, connectorText, lookOf).map((o) => ({
          ...o,
          label: o.label || t(o.key === HAND.key ? 'origin.hand' : 'origin.forge'),
        }))
      : [],
  );
  const provenance = $derived(event ? sourceOf(event.source, connectorText)?.provenance : undefined);

  const figures = $derived.by(() => {
    if (!event) return [];
    const out: { label: string; value: string }[] = [];
    for (const f of fields) {
      const v = event.measures?.[f.id];
      if (v !== undefined) out.push({ label: f.name, value: valueText(f, v) });
    }
    const speed = speedOf(fields, event);
    // What we work out ourselves steps aside for a measure of the same name.
    const own = (label: string) => !out.some((f) => f.label.toLowerCase() === label.toLowerCase());
    if (speed !== null && own(t('track.avgSpeed')))
      out.push({ label: t('track.avgSpeed'), value: `${fmtNumber(speed, 1)} ${t('track.kmh')}` });
    if (event.ended_at && own(t('track.duration')))
      out.unshift({ label: t('track.duration'), value: clockDuration(durationOf(event)) });
    return out;
  });

  /** This entry among the ones around it, on the tile's main measure. */
  const main = $derived(mainMeasure(fields, isSpan(tile)));
  const bars = $derived.by(() => {
    if (!page || !main) return [];
    const from = Math.max(0, Math.min(page.at - 3, page.events.length - 7));
    const near = page.events.slice(from, from + 7);
    const top = Math.max(...near.map((e) => main.of(e) ?? 0));
    if (near.length < 2 || !(top > 0)) return [];
    return near.map((e) => {
      const v = main.of(e);
      return { e, text: v === null ? '–' : main.text(v), h: Math.max(4, ((v ?? 0) / top) * 64) };
    });
  });
  /** « 3 km de plus que la moyenne du mois », once the month holds a few entries. */
  const versus = $derived.by(() => {
    if (!event || !main?.field) return null;
    const v = main.of(event);
    const month = periodKey(evDay(event), 'month');
    const [sum] = fieldSummariesOfDays([main.field], daysInRange(days, 'month', month, month));
    if (v === null || sum.average === null || sum.count < 3) return null;
    const diff = v - sum.average;
    if (Math.abs(diff) < Math.abs(sum.average) * 0.02) return t('read.same');
    return t(diff > 0 ? 'read.more' : 'read.less', {
      v: valueText(main.field, Math.round(Math.abs(diff) * 10) / 10),
    });
  });

  let profile = $state('');

  let from: { x: number; y: number } | null = null;
  function touch(e: TouchEvent) {
    const p = e.touches[0];
    // The edges belong to the phone's own back gesture, two fingers to a zoom; a dialog on top keeps its touches.
    const mine = e.touches.length === 1 && p.clientX > 24 && p.clientX < innerWidth - 24;
    from = mine && !(e.target as Element).closest('dialog') ? { x: p.clientX, y: p.clientY } : null;
  }
  function release(e: TouchEvent) {
    if (!from) return;
    const p = e.changedTouches[0];
    const [dx, dy] = [p.clientX - from.x, p.clientY - from.y];
    from = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > 2 * Math.abs(dy)) show(dx < 0 ? newer : older);
  }
  function key(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey || document.querySelector('dialog[open]')) return;
    if (e.key === 'ArrowLeft') show(older);
    if (e.key === 'ArrowRight') show(newer);
  }
</script>

<svelte:window onkeydown={key} />

<!-- The swipe doubles the two buttons at the bottom. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="page read" ontouchstart={touch} ontouchend={release}>
  <header class="topbar">
    <button class="icon-btn" onclick={onback} aria-label={t('read.back')}>←</button>
    <h1>{tile.icon ?? ''} {tile.name}</h1>
    {#if event}
      <button class="icon-btn" onclick={() => onedit(event)} aria-label={t('read.edit')} title={t('read.edit')}>
        ✏️
      </button>
    {/if}
  </header>

  {#if page && event}
    {#if page.trace}<TraceHero file={page.trace} bind:profile />{/if}

    <section class="head">
      <h2 bind:this={heading} tabindex="-1" aria-live="polite">{title(event)}</h2>
      <p class="muted">
        {fmtTime(Date.parse(event.occurred_at))}{#if event.ended_at}{' → '}{fmtEnd(
            event.occurred_at,
            event.ended_at,
          )}{/if}
        {#each badges as o, i (o.key + i)}{' '}<span role="img" title={o.label} aria-label={o.label}>
            {o.icon}
          </span>{/each}
      </p>
    </section>

    {#if figures.length}
      <dl class="figures">
        {#each figures as f, i (i)}
          <div>
            <dd>{f.value}</dd>
            <dt>{f.label}</dt>
          </div>
        {/each}
      </dl>
    {/if}

    {#if event.note}<p class="card note">{event.note}</p>{/if}

    {#if page.trace && profile}
      <section>
        <p class="small muted">{t('track.altitude')}</p>
        <svg class="profile" viewBox="0 0 350 56" preserveAspectRatio="none" role="img" aria-label={t('track.profile')}>
          <path d="{profile}L350 56L0 56Z" fill="var(--c)" fill-opacity="0.18" />
          <path d={profile} fill="none" stroke="var(--c)" stroke-width="2" vector-effect="non-scaling-stroke" />
        </svg>
      </section>
    {/if}

    {#if bars.length}
      <section>
        <p class="versus">{versus ?? main?.field?.name ?? t('track.duration')}</p>
        <div class="bars">
          {#each bars as b (b.e.id)}
            <button
              aria-current={b.e.id === event.id ? 'true' : undefined}
              aria-label="{short(b.e)}, {b.text}"
              onclick={() => show(b.e)}
            >
              <span class="small">{b.text}</span>
              <span class="bar" style:height="{b.h}px"></span>
              <span class="small muted">{fmtKey(evDay(b.e), { day: 'numeric', month: 'numeric' })}</span>
            </button>
          {/each}
        </div>
      </section>
    {/if}

    {#if page.files.length}
      <section class="files" aria-label={t('attach.title')}>
        {#each page.files as f (f.id)}
          <button
            class="btn small"
            onclick={() => void downloadAttachment(f)}
            aria-label="{t('attach.download')} {f.name}"
          >
            {#if f.thumb}<img src={f.thumb} alt="" />{:else}📎{/if}
            <span>{f.name}</span>
          </button>
        {/each}
      </section>
    {/if}

    {#if provenance}
      <p class="small muted">
        {provenance.line}{#if provenance.url}{' '}<a href={provenance.url} target="_blank" rel="noreferrer">
            {provenance.urlLabel}
          </a>{/if}
      </p>
    {/if}

    <nav class="turn" aria-label={t('read.nav')}>
      <button disabled={!older} onclick={() => show(older)}>
        {#if older}‹ {short(older)}{:else}{t('read.first')}{/if}
      </button>
      <button disabled={!newer} onclick={() => show(newer)}>
        {#if newer}{short(newer)} ›{:else}{t('read.last')}{/if}
      </button>
    </nav>
  {:else}
    <p class="muted">{t('common.loading')}</p>
  {/if}
</div>

<style>
  .read {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding-bottom: calc(80px + env(safe-area-inset-bottom));
  }
  .head h2,
  .head p {
    margin: 0;
  }
  .head h2 {
    outline: none;
    font-size: 1.5rem;
    line-height: 1.15;
  }
  .figures {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
    gap: 12px;
    margin: 0;
  }
  .figures div {
    display: flex;
    flex-direction: column;
  }
  .figures dd {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1.45rem;
    font-weight: 700;
    line-height: 1.15;
  }
  .figures dt {
    font-size: 0.85rem;
    color: var(--muted);
  }
  .note {
    margin: 0;
    white-space: pre-line;
    overflow-wrap: anywhere;
  }
  section p {
    margin: 0 0 4px;
  }
  .profile {
    display: block;
    width: 100%;
    height: 56px;
  }
  .versus {
    font-weight: 600;
  }
  .bars {
    display: flex;
    align-items: flex-end;
    gap: 6px;
  }
  .bars button {
    flex: 1 1 0;
    min-width: 0;
    min-height: 112px;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    gap: 4px;
    padding: 0;
    border: 0;
    background: none;
    text-align: center;
    cursor: pointer;
  }
  .bars .small {
    font-size: 0.75rem;
    line-height: 1.2;
  }
  .bar {
    border-radius: 8px;
    background: color-mix(in srgb, var(--c) 35%, var(--surface));
  }
  .bars [aria-current] .bar {
    background: var(--c);
  }
  .bars [aria-current] {
    font-weight: 700;
  }
  .files {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .files .btn {
    min-height: 44px;
    max-width: 100%;
  }
  .files span {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .files img {
    width: 36px;
    height: 36px;
    object-fit: cover;
    border-radius: 8px;
  }
  .turn {
    position: fixed;
    inset: auto 0 0;
    z-index: 5;
    display: flex;
    justify-content: space-between;
    padding: 6px 12px calc(6px + env(safe-area-inset-bottom));
    background: var(--surface);
    border-top: 1px solid var(--border);
  }
  .turn button {
    min-height: 48px;
    padding: 0 12px;
    border: 0;
    background: none;
    font-weight: 600;
    cursor: pointer;
  }
  .turn button:disabled {
    color: var(--muted);
    font-weight: 400;
    cursor: default;
  }
</style>

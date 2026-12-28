<script lang="ts">
  import { db } from '../../lib/db/client';
  import { clockDuration, fmtDateTime, t, untilLabel } from '../../lib/i18n/index.svelte';
  import { isSpan } from '../../lib/domain/span';
  import { unitLabel } from '../../lib/templates';
  import type { LifeEvent, Tile, TileField } from '../../lib/types';
  import { toast } from '../../lib/state.svelte';
  import { PLANNED_SLACK, needsCompletion } from '../../lib/domain/planned';
  import DateTimeInput from './DateTimeInput.svelte';
  import { sourceOf } from '../../lib/connectors/registry';
  import { connectorText, originOf } from '../../lib/origin';
  import { lookOf } from '../../lib/sources.svelte';
  import StarInput from './StarInput.svelte';
  import { isRating, toRating } from '../../lib/domain/rating';
  import Attachments from './Attachments.svelte';
  import TracePreview from './TracePreview.svelte';
  import SameFact from './SameFact.svelte';
  import { attachAll, type PendingFile } from '../../lib/attach';

  let {
    tile,
    fields,
    event = null,
    mode = 'done',
    typical = 3_600_000,
    usualStart = null,
    onclose,
  }: {
    tile: Tile;
    fields: TileField[];
    event?: LifeEvent | null;
    /** For a new event: already happened, or planned for later. `stop`: end a running period now. */
    mode?: 'done' | 'plan' | 'stop';
    /** Span tiles: usual length of a period, to suggest an end (ms). */
    typical?: number;
    /** Span tiles: usual start time, in minutes after midnight (bedtime), to suggest a start. */
    usualStart?: number | null;
    onclose: () => void;
  } = $props();

  /** An event a calendar brought: its date belongs to the calendar. */
  // svelte-ignore state_referenced_locally
  const source = sourceOf(event?.source, connectorText);
  /** The name and icon of the event's own source, as the user set them (not of the events linked to it: the banners speak of this one). */
  // svelte-ignore state_referenced_locally
  const origin = originOf({ source: event?.source ?? null }, connectorText, lookOf);

  /** A measure is a number (comma or dot). Required once the event happened, optional while it is planned. */
  const NUMBER = '\\s*-?\\d+([.,]\\d+)?\\s*';

  let dialog: HTMLDialogElement;

  /** Tomorrow (calendar day), at the next full hour, never past 23:00 (else late evening lands on the day after). */
  function defaultPlanned(): number {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, Math.min(now.getHours() + 1, 23));
    return d.getTime();
  }

  // svelte-ignore state_referenced_locally
  const spans = isSpan(tile);
  /**
   * Span tiles: the last (or, planned, the next) usual start, so that « earlier… » on a
   * sleep tile suggests last night rather than the last hours.
   */
  function usual(future: boolean): number | null {
    if (usualStart === null) return null;
    const d = new Date();
    d.setHours(0, Math.round(usualStart / 5) * 5, 0, 0);
    let at = d.getTime();
    if (future) while (at <= Date.now() + PLANNED_SLACK) at += 86_400_000;
    else while (at + typical > Date.now()) at -= 86_400_000;
    return at;
  }
  // svelte-ignore state_referenced_locally
  let when = $state(
    event
      ? Date.parse(event.occurred_at)
      : mode === 'plan'
        ? ((spans ? usual(true) : null) ?? defaultPlanned())
        : spans
          ? (usual(false) ?? Date.now() - typical)
          : Date.now(),
  );
  /** Span tiles: end of the period. */
  // svelte-ignore state_referenced_locally
  let end = $state(
    event?.ended_at
      ? Date.parse(event.ended_at)
      : mode === 'stop'
        ? Date.now()
        : event
          ? Date.parse(event.occurred_at) + typical
          : Math.min(when + typical, mode === 'plan' ? Infinity : Date.now()),
  );
  /** Span tiles: the period is still running (no end yet). */
  // svelte-ignore state_referenced_locally
  let ongoing = $state(
    spans && !!event && !event.ended_at && mode !== 'stop' && Date.parse(event.occurred_at) <= Date.now(),
  );
  $effect(() => {
    // Moving the start past the end pushes the end along.
    if (spans && end <= when) end = when + typical;
  });
  // svelte-ignore state_referenced_locally
  let note = $state(event?.note ?? '');
  // svelte-ignore state_referenced_locally
  let values = $state<Record<string, string>>(
    Object.fromEntries(
      fields.map((f) => [f.id, event?.measures?.[f.id] !== undefined ? String(event.measures[f.id]) : '']),
    ),
  );
  /** Star ratings (measures in ★): a number or null, never required. */
  // svelte-ignore state_referenced_locally
  let ratings = $state<Record<string, number | null>>(
    Object.fromEntries(fields.filter(isRating).map((f) => [f.id, toRating(event?.measures?.[f.id])])),
  );
  let busy = $state(false);
  /** Files chosen for a new entry, attached once it is saved. */
  let pendingFiles = $state.raw<PendingFile[]>([]);
  /** Picked a date in the future: the event is planned and only counts once its time comes. */
  const planned = $derived(when > Date.now() + PLANNED_SLACK);
  /** A planned event whose time has come, still missing its numbers. */
  // svelte-ignore state_referenced_locally
  const completing = event ? needsCompletion(event, fields, Date.now()) : false;

  $effect(() => {
    dialog.showModal();
  });

  function setPlanned(on: boolean) {
    if (on && !planned) {
      when = (spans ? usual(true) : null) ?? defaultPlanned();
      end = when + typical;
      ongoing = false;
    }
    if (!on && planned) {
      when = spans ? (usual(false) ?? Date.now() - typical) : Date.now();
      end = spans ? Math.min(when + typical, Date.now()) : when;
    }
  }
  /** Measures can wait while the event is planned, or the period still running. */
  const optional = $derived(planned || (spans && ongoing));
  /**
   * Measures an event that is already over was saved without (its source does not know them, or the measure
   * was added to the tile later): they can stay empty. An event to complete, or a period being ended, still asks for them.
   */
  // svelte-ignore state_referenced_locally
  const over =
    !!event &&
    !completing &&
    Date.parse(event.occurred_at) <= Date.now() &&
    !(spans && (!event.ended_at || Date.parse(event.ended_at) > Date.now()));
  // svelte-ignore state_referenced_locally
  const unknown = new Set(over ? fields.filter((f) => event?.measures?.[f.id] === undefined).map((f) => f.id) : []);
  const canSkip = (f: TileField) => optional || unknown.has(f.id);

  async function save(e: SubmitEvent) {
    e.preventDefault();
    const measures: Record<string, number> = {};
    for (const f of fields) {
      if (isRating(f)) {
        const r = ratings[f.id];
        if (r !== null && r !== undefined) measures[f.id] = r;
        continue;
      }
      const raw = values[f.id]?.trim() ?? '';
      if (!raw && canSkip(f)) continue;
      const n = Number(raw.replace(',', '.') || NaN);
      if (!Number.isFinite(n)) {
        toast(t('event.measureRequired'));
        return;
      }
      measures[f.id] = n;
    }
    if (spans && !ongoing && end <= when) {
      toast(t('span.endBeforeStart'));
      return;
    }
    busy = true;
    try {
      const date = new Date(when);
      const saved = await db.write('saveEvent', {
        id: event?.id,
        tile_id: tile.id,
        occurred_at: date.toISOString(),
        tz_offset: -date.getTimezoneOffset(),
        measures,
        note,
        ...(spans ? { ended_at: ongoing && !planned ? null : new Date(end).toISOString() } : {}),
      });
      if (pendingFiles.length) await attachAll(saved.id, pendingFiles);
      if (!event)
        toast(
          planned
            ? t('up.planned', { name: tile.name, when: untilLabel(when, Date.now()) })
            : t('dash.logged', { name: tile.name }),
          {
            icon: planned ? '📅' : (tile.icon ?? undefined),
          },
        );
      close();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    } finally {
      busy = false;
    }
  }

  async function remove() {
    if (!event) return;
    const id = event.id;
    await db.write('deleteEvent', id);
    toast(
      t(completing ? 'todo.skipped' : 'event.deleted'),
      { icon: '🗑️', action: { label: t('common.undo'), run: () => void db.write('restoreEvent', id) } },
      8000,
    );
    close();
  }

  function close() {
    dialog?.close();
  }
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="event-title">
  <form class="dialog-body" onsubmit={save}>
    <h2 id="event-title" style="margin-top:0">
      {#if completing}✍️ {t('todo.title')}{:else}{tile.icon ?? ''}
        {event ? t('event.title') : planned ? t('up.planTitle') : t('event.newTitle')}{/if} · {tile.name}
    </h2>
    {#if event}<TracePreview eventId={event.id} />{/if}
    {#if source?.provenance}
      <p class="banner small from">
        {origin.icon}
        {#if origin.label}<b>{origin.label}</b>{' · '}{/if}{source.provenance.line}{#if source.provenance.url}{' '}<a
            href={source.provenance.url}
            target="_blank"
            rel="noreferrer"
          >
            {source.provenance.urlLabel}
          </a>{/if}
      </p>
    {/if}
    {#if source?.banner && event}
      <p class="banner small from">{origin.icon} {t(source.banner, { name: origin.label || source.name })}</p>
    {/if}
    {#if source?.datesLocked && event}
      <div class="field">
        <span>{t('event.when')}</span>
        <div class="ro">
          {fmtDateTime(event.occurred_at)}{#if event.ended_at}
            – {fmtDateTime(event.ended_at)}{/if}
        </div>
      </div>
    {:else if completing && event}
      <p class="muted intro">{t('todo.intro', { when: fmtDateTime(event.occurred_at) })}</p>
    {:else}
      <div class="segmented mode" role="group" aria-label={t('event.when')}>
        <button type="button" aria-pressed={!planned} onclick={() => setPlanned(false)}>✅ {t('up.done')}</button>
        <button type="button" aria-pressed={planned} onclick={() => setPlanned(true)}>📅 {t('up.planned.tab')}</button>
      </div>
    {/if}
    {#if !source?.datesLocked}
      <div class="field">
        <span>{spans ? t('span.start') : t('event.when')}</span>
        <DateTimeInput bind:value={when} label={spans ? t('span.start') : t('event.when')} future={planned} />
        {#if planned}<p class="small muted planned">📅 {t('up.hint', { when: untilLabel(when, Date.now()) })}</p>{/if}
      </div>
      {#if spans}
        <div class="field">
          <span>{t('span.stop')}</span>
          {#if !planned}
            <label class="check"><input type="checkbox" bind:checked={ongoing} /> {t('span.running')}</label>
          {/if}
          {#if !ongoing || planned}
            <DateTimeInput bind:value={end} label={t('span.stop')} future={planned} />
            <p class="length">{clockDuration(end - when)}</p>
          {/if}
        </div>
      {/if}
    {/if}
    {#each fields as f (f.id)}
      {#if isRating(f)}
        <div class="field">
          <span class="measure">
            <span>{f.name}</span>
            <span class="small muted optional">{t('up.optional')}</span>
          </span>
          <StarInput bind:value={ratings[f.id]} label={f.name} />
        </div>
      {:else}
        <label class="field">
          <span class="measure">
            <span>{f.name}{f.unit ? ` (${unitLabel(f.unit)})` : ''}</span>
            {#if canSkip(f)}<span class="small muted optional">{t('up.optional')}</span>{/if}
          </span>
          <input
            type="text"
            inputmode="decimal"
            class={{ later: optional }}
            bind:value={values[f.id]}
            autocomplete="off"
            required={!canSkip(f)}
            pattern={NUMBER}
            placeholder={optional ? t('up.later') : undefined}
            title={t('event.measureRequired')}
          />
        </label>
      {/if}
    {/each}
    <label class="field">
      <span>{t('event.note')}</span>
      <textarea bind:value={note} placeholder={t('event.notePlaceholder')}></textarea>
    </label>
    <Attachments eventId={event?.id ?? null} bind:pending={pendingFiles} />
    {#if event}<SameFact eventId={event.id} />{/if}
    <div class="dialog-actions">
      {#if completing}
        <button type="button" class="btn" onclick={close}>{t('todo.later')}</button>
      {:else}
        {#if event}
          <button type="button" class="btn danger" onclick={remove}>{t('common.delete')}</button>
          <span class="grow"></span>
        {/if}
        <button type="button" class="btn" onclick={close}>{t('common.cancel')}</button>
      {/if}
      <button type="submit" class="btn primary" disabled={busy}>
        {planned && !event ? t('up.plan') : t('common.save')}
      </button>
    </div>
    {#if completing}
      <button type="button" class="skip" onclick={remove}>🚫 {t('todo.skip')}</button>
    {/if}
  </form>
</dialog>

<style>
  .planned {
    margin: 0;
  }
  .from {
    margin: 0 0 12px;
  }
  .ro {
    background: var(--surface-2);
    border-radius: var(--radius-sm);
    padding: 10px 14px;
  }
  .skip {
    display: block;
    min-height: 44px;
    margin: 12px 0 0 auto;
    border: 0;
    background: none;
    padding: 6px 4px;
    color: var(--muted);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
    text-decoration: underline;
  }
  .intro {
    margin: -4px 0 12px;
  }
  .mode {
    display: grid;
    grid-template-columns: 1fr 1fr;
    margin-bottom: 12px;
  }
  .measure {
    display: flex;
    justify-content: space-between;
    gap: 8px;
  }
  .optional {
    font-weight: 400;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 8px;
    font-weight: 400;
  }
  .check input {
    width: auto;
  }
  .length {
    margin: 2px 0 0;
    text-align: center;
    font-family: var(--font-display);
    font-size: 1.5rem;
    font-weight: 800;
  }
  input.later {
    border-style: dashed;
    background: var(--bg);
  }
</style>

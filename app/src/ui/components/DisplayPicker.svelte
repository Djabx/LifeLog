<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import { autoDisplay, displayOptions, lockedOptions, type Display, type Unlock } from '../../lib/domain/display';
  import { displayLabel, figureOf } from '../../lib/figure';
  import type { TrackerView } from '../../lib/state.svelte';
  import type { Period } from '../../lib/types';

  /**
   * What a tile shows big: one live preview per choice that makes sense for this tracker,
   * computed from its real data, with « Auto » first. A measure, once picked, also asks
   * whether to show its last value or its total over a period. The choices this tracker is not
   * offered yet come after, greyed out, with what would offer them: a tap opens that setting.
   */
  let {
    view,
    value,
    now,
    onpick,
    onunlock,
    canPlan = false,
  }: {
    /** The tracker as it would be saved: its own events, the fields being edited. */
    view: TrackerView;
    /** The choice: null for Auto. */
    value: Display | null;
    now: number;
    onpick: (d: Display | null) => void;
    /** Opens what a greyed-out choice needs. None: the greyed-out choices only say it. */
    onunlock?: (u: Unlock) => void;
    /** A planned event can be added from here (the tile's sheet, not the form of a new tracker). */
    canPlan?: boolean;
  } = $props();

  const tr = $derived(view.tracker);
  const auto = $derived(autoDisplay(tr, view.fields, view.events.length, view.upcoming.length > 0));
  const options = $derived(displayOptions(tr, view.fields, view.upcoming.length > 0, value));
  const locked = $derived(lockedOptions(tr, view.fields, view.upcoming.length > 0));
  const canUnlock = (u: Unlock) => !!onunlock && (u !== 'plan' || canPlan);
  const key = (d: Display) => (d.kind === 'measure' ? `measure:${d.field}` : d.kind);
  const selected = $derived(value ? key(value) : 'auto');

  function setAgg(agg: 'last' | 'sum' | 'avg', period: Period = value?.period ?? 'week') {
    if (value?.kind !== 'measure') return;
    onpick(
      agg === 'last'
        ? { kind: 'measure', field: value.field, agg: 'last' }
        : { kind: 'measure', field: value.field, agg, period },
    );
  }
</script>

<div class="pick" role="radiogroup" aria-label={t('display.big')}>
  {#each [null, ...options] as d (d ? key(d) : 'auto')}
    {@const fig = figureOf(view, d ?? auto, now)}
    {@const k = d ? key(d) : 'auto'}
    <button type="button" class="opt" role="radio" aria-checked={selected === k} onclick={() => onpick(d)}>
      <span class="k">{d ? displayLabel(d, view) : t('display.auto')}</span>
      <span class="v" class:none={fig.none}>{fig.small}</span>
      <span class="s">{d ? fig.sub || ' ' : displayLabel(auto, view)}</span>
    </button>
  {/each}
  {#each locked as { display, unlock } (unlock)}
    <button type="button" class="opt locked" disabled={!canUnlock(unlock)} onclick={() => onunlock?.(unlock)}>
      <span class="k">{displayLabel(display, view)}</span>
      <span class="s">
        🔒 {t(unlock === 'plan' && !canUnlock(unlock) ? 'display.lock.planTile' : `display.lock.${unlock}`)}
      </span>
    </button>
  {/each}
</div>

{#if value?.kind === 'measure'}
  <div class="agg">
    <span class="small">{t('display.measure.count')}</span>
    <div class="segmented">
      <button type="button" aria-pressed={value.agg === 'sum'} onclick={() => setAgg('sum')}>
        {t('display.measure.sum')}
      </button>
      <button type="button" aria-pressed={value.agg === 'avg'} onclick={() => setAgg('avg')}>
        {t('display.measure.avg')}
      </button>
      <button type="button" aria-pressed={value.agg !== 'sum' && value.agg !== 'avg'} onclick={() => setAgg('last')}>
        {t('display.measure.last')}
      </button>
    </div>
    {#if value.agg === 'sum' || value.agg === 'avg'}
      <label class="row">
        {t('display.measure.per')}
        <select
          value={value.period ?? 'week'}
          onchange={(e) =>
            setAgg(value.agg === 'avg' ? 'avg' : 'sum', (e.currentTarget as HTMLSelectElement).value as Period)}
          style="width:auto"
        >
          <option value="day">{t('period.day')}</option>
          <option value="week">{t('period.week')}</option>
          <option value="month">{t('period.month')}</option>
        </select>
      </label>
    {/if}
  </div>
{/if}

<style>
  .pick {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
    gap: 8px;
  }
  .opt {
    position: relative;
    display: grid;
    gap: 2px;
    align-content: start;
    min-width: 0;
    padding: 9px 12px;
    cursor: pointer;
    border: 2px solid var(--border);
    border-radius: 16px;
    background: var(--surface);
    color: inherit;
    font: inherit;
    text-align: left;
  }
  .opt[aria-checked='true'] {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent);
  }
  .opt[aria-checked='true']::after {
    content: '✓';
    position: absolute;
    top: 7px;
    right: 8px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: var(--accent-text);
    font-size: 0.7rem;
    font-weight: 900;
  }
  /* Not offered yet: dashed, faded, and says what it needs. */
  .opt.locked {
    border-style: dashed;
    background: transparent;
    align-content: center;
  }
  .opt.locked .k {
    color: var(--muted);
  }
  .opt.locked .k,
  .opt.locked .s {
    white-space: normal;
  }
  .opt.locked:disabled {
    cursor: default;
    opacity: 0.75;
  }
  .k {
    font-size: 0.72rem;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--accent);
    padding-right: 22px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .v {
    font-family: var(--font-display);
    font-size: 1.15rem;
    font-weight: 800;
    line-height: 1.15;
    letter-spacing: -0.01em;
    overflow-wrap: anywhere;
  }
  .v.none {
    color: var(--muted);
    font-size: 1rem;
  }
  .s {
    font-size: 0.78rem;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .agg {
    display: grid;
    gap: 8px;
    margin-top: 10px;
    padding: 12px;
    border-radius: 14px;
    border: 1.5px dashed var(--border);
    background: var(--surface);
  }
  .agg .row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
</style>

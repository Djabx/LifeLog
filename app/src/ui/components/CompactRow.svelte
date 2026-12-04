<script lang="ts">
  import { figureOf } from '../../lib/figure';
  import { quickLog } from '../../lib/quicklog';
  import { go } from '../../lib/router.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import type { TrackerView } from '../../lib/state.svelte';
  import type { LifeEvent } from '../../lib/types';

  let { view, now, onlog, selecting = false, selected = false, ontoggle = () => {} }: { view: TrackerView; now: number; selecting?: boolean; selected?: boolean; ontoggle?: () => void; onlog: (v: TrackerView, mode?: 'done' | 'plan' | 'stop', event?: LifeEvent) => void } = $props();
  const tr = $derived(view.tracker);
  const fig = $derived(figureOf(view, view.display, now, 'small'));
  /** Fed only by external data: nothing to press. */
  const readOnly = $derived(tr.manual === 0);
</script>

<div class="row" class:sel={selected} style:--c={tr.color ?? 'var(--accent)'}>
  <button class="open" onclick={() => (selecting ? ontoggle() : go(`t/${tr.id}`))} aria-label={tr.name} aria-pressed={selecting ? selected : undefined}>
    {#if selecting}<span class="box" class:on={selected} aria-hidden="true">{selected ? '✓' : ''}</span>{/if}
    <span class="icon" aria-hidden="true">{tr.icon ?? '•'}</span>
    <span class="text">
      <span class="name">{tr.name}</span>
      <span class="when" class:lapsed={fig.lapsed}>{fig.sub || fig.small}</span>
    </span>
    <span class="val" class:none={fig.none} class:lapsed={fig.lapsed}>{fig.big}</span>
  </button>
  {#if !readOnly && !selecting}
    <button class="log" onclick={() => quickLog(view, (mode, event) => onlog(view, mode, event))} aria-label="{view.span ? (view.running ? t('span.stop') : t('span.start')) : t('dash.log')} {tr.name}">{view.span ? (view.running ? '⏹' : '▶') : t('dash.log')}</button>
  {/if}
</div>

<style>
  .row { display: flex; align-items: center; gap: 8px; padding: 6px 8px 6px 10px; border-top: 1px solid var(--border); }
  .open { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; border: 0; background: none; padding: 0; text-align: left; cursor: pointer; color: inherit; }
  .icon { flex: none; width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; font-size: 1.05rem; background: color-mix(in srgb, var(--c) 16%, var(--surface)); }
  .box { flex: none; width: 22px; height: 22px; border-radius: 7px; border: 2px solid var(--border); display: grid; place-items: center; font-size: 0.8rem; color: #fff; }
  .box.on { background: var(--accent); border-color: var(--accent); color: var(--accent-text); }
  .row.sel { background: color-mix(in srgb, var(--accent) 8%, transparent); }
  .text { flex: 1; min-width: 0; display: grid; }
  .name { font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .when { color: var(--muted); font-size: 0.78rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .val { flex: none; font-family: var(--font-display); font-weight: 800; font-size: 1.02rem; white-space: nowrap; max-width: 45%; overflow: hidden; text-overflow: ellipsis; }
  .val.none { color: var(--muted); font-size: 0.9rem; }
  .lapsed { color: var(--bad); }
  .log { flex: none; border: 0; cursor: pointer; border-radius: 999px; min-height: 32px; min-width: 44px; padding: 0 10px; background: var(--c); color: #fff; color: lch(from var(--c) calc((68 - l) * 100) 0 0); font-family: var(--font-display); font-weight: 800; }
  .log:active { transform: scale(0.94); }
</style>

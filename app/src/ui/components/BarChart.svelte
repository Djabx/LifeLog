<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';

  let {
    data,
    color,
    target = null,
    labelOf,
    fmt = String,
    short = fmt,
  }: {
    /** `planned`: what is planned in the period, drawn as an outlined part on top of its bar. */
    data: { key: string; count: number; planned?: number }[];
    color: string;
    target?: number | null;
    labelOf: (key: string) => string;
    /** How a bar's value reads (a count by default). */
    fmt?: (n: number) => string;
    /** The same above the bar, where there is little room. */
    short?: (n: number) => string;
  } = $props();
  const step = $derived(Math.ceil(data.length / 6));
  const max = $derived(Math.max(target ?? 0, ...data.map((d) => d.count + (d.planned ?? 0))) || 1);
  const title = (d: (typeof data)[number]) =>
    `${labelOf(d.key)} : ${fmt(d.count)}` + (d.planned ? ` · ${t('chart.planned', { n: fmt(d.planned) })}` : '');
</script>

<div class="chart" style:--c={color}>
  {#if target}
    <div class="target" style:bottom="{(target / max) * 100}%" aria-hidden="true"></div>
  {/if}
  {#each data as d, i (d.key)}
    <div class="col" title={title(d)}>
      <span class="n">
        {d.count ? short(d.count) : ''}{#if d.planned}<span class="plus">
            {d.count ? ' ' : ''}+{short(d.planned)}
          </span>{/if}
      </span>
      {#if d.planned}<div
          class={['bar planned', { alone: !d.count }]}
          style:height="{(d.planned / max) * 100}%"
        ></div>{/if}
      <div class={['bar', { under: !!d.planned }]} style:height="{(d.count / max) * 100}%"></div>
      <span class="lbl">{(data.length - 1 - i) % step === 0 ? labelOf(d.key) : ''}</span>
    </div>
  {/each}
</div>

<style>
  .chart {
    position: relative;
    display: flex;
    align-items: flex-end;
    gap: 4px;
    height: 160px;
    padding-top: 18px;
  }
  .col {
    flex: 1;
    min-width: 0;
    height: 100%;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    align-items: center;
    gap: 2px;
  }
  .bar {
    width: 100%;
    border-radius: 4px 4px 0 0;
    background: var(--c);
    min-height: 0;
  }
  .bar.under {
    border-radius: 0;
    margin-top: -2px;
  }
  /* Planned: an outline of the tile's colour, like planned days in the calendar. */
  .bar.planned {
    box-sizing: border-box;
    border: 2px dashed var(--c);
    border-bottom: 0;
    background: color-mix(in srgb, var(--c) 12%, transparent);
  }
  .bar.planned.alone {
    border-bottom: 2px dashed var(--c);
  }
  .n {
    font-size: 0.7rem;
    color: var(--muted);
    white-space: nowrap;
  }
  .plus {
    color: var(--c);
    font-weight: 700;
  }
  .lbl {
    font-size: 0.65rem;
    color: var(--muted);
    white-space: nowrap;
    height: 1em;
    overflow: visible;
  }
  .target {
    position: absolute;
    left: 0;
    right: 0;
    border-top: 2px dashed var(--muted);
    margin-bottom: 18px;
    opacity: 0.6;
  }
</style>

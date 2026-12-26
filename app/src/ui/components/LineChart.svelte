<script lang="ts">
  /**
   * Curves of averages per period (one per measure). Made to be read with two values as with twelve:
   * the values are written where there is room, a dashed line spans the periods without any, and a
   * lone curve shows the spread of each period.
   */
  import type { MeasurePoint } from '../../lib/domain/stats';

  let {
    series,
    labelOf,
    fmt,
  }: {
    /** `fmt`: how the values of a curve read, when it is not as on the axis. */
    series: { name: string; color: string; points: MeasurePoint[]; fmt?: (n: number) => string }[];
    labelOf: (key: string) => string;
    fmt: (n: number) => string;
  } = $props();

  const W = 320;
  const H = 150;
  const PAD = { top: 20, right: 8, bottom: 18, left: 34 };

  const n = $derived(series[0]?.points.length ?? 0);
  /** Several values in a period, on a lone curve: a bar from the lowest to the highest. */
  const spread = (p: MeasurePoint) => series.length === 1 && p.count > 1 && p.min !== p.max;
  const values = $derived(
    series.flatMap((s) => s.points.flatMap((p) => (p.avg === null ? [] : spread(p) ? [p.min!, p.max!] : [p.avg]))),
  );
  const bounds = $derived.by(() => {
    if (!values.length) return { lo: 0, hi: 1 };
    let lo = Math.min(...values);
    let hi = Math.max(...values);
    if (lo === hi) {
      lo -= Math.abs(lo) * 0.1 || 1;
      hi += Math.abs(hi) * 0.1 || 1;
    }
    const margin = (hi - lo) * 0.1;
    return { lo: lo - margin, hi: hi + margin };
  });
  const step = $derived(Math.ceil(n / 6));

  const x = (i: number) =>
    PAD.left + (n <= 1 ? (W - PAD.left - PAD.right) / 2 : (i * (W - PAD.left - PAD.right)) / (n - 1));
  const y = (v: number) => PAD.top + (1 - (v - bounds.lo) / (bounds.hi - bounds.lo)) * (H - PAD.top - PAD.bottom);

  /** The lines between the values of a series; `gap`: over periods without a value. */
  function lines(points: MeasurePoint[]) {
    const at = points.flatMap((p, i) => (p.avg === null ? [] : [{ i, x: x(i), y: y(p.avg) }]));
    return at.slice(1).map((b, k) => ({ a: at[k], b, gap: b.i - at[k].i > 1 }));
  }
  /** The values written above their points: the latest first, then those that leave room. */
  function labels(points: MeasurePoint[], text: (n: number) => string) {
    const out: { key: string; x: number; y: number; text: string }[] = [];
    let left = Infinity;
    for (let i = points.length - 1; i >= 0; i--) {
      const p = points[i];
      if (p.avg === null) continue;
      const s = text(p.avg);
      const half = s.length * 2.6;
      if (x(i) + half > left) continue;
      left = x(i) - half - 3;
      out.push({ key: p.key, x: x(i), y: y(p.avg) - 7, text: s });
    }
    return out;
  }
</script>

{#if values.length}
  <svg viewBox="0 0 {W} {H}" role="img" aria-label={series.map((s) => s.name).join(', ')}>
    <line class="grid" x1={PAD.left} x2={W - PAD.right} y1={y(bounds.hi)} y2={y(bounds.hi)} />
    <line class="grid" x1={PAD.left} x2={W - PAD.right} y1={y(bounds.lo)} y2={y(bounds.lo)} />
    <text class="axis" x={PAD.left - 4} y={y(bounds.hi) + 3} text-anchor="end">{fmt(bounds.hi)}</text>
    <text class="axis" x={PAD.left - 4} y={y(bounds.lo) + 3} text-anchor="end">{fmt(bounds.lo)}</text>
    {#each series as s, k (k)}
      {const text = $derived(s.fmt ?? fmt)}
      {#each lines(s.points) as l (l.b.i)}
        <line class={['curve', { gap: l.gap }]} x1={l.a.x} y1={l.a.y} x2={l.b.x} y2={l.b.y} stroke={s.color} />
      {/each}
      {#each s.points as p, i (p.key)}
        {#if p.avg !== null}
          {#if spread(p)}
            <line class="spread" x1={x(i)} x2={x(i)} y1={y(p.min!)} y2={y(p.max!)} stroke={s.color} />
          {/if}
          <circle cx={x(i)} cy={y(p.avg)} r="4" fill={s.color}>
            <title>
              {s.name} · {labelOf(p.key)} : {text(p.avg)}{p.count > 1
                ? ` (${text(p.min ?? 0)} – ${text(p.max ?? 0)})`
                : ''}
            </title>
          </circle>
        {/if}
      {/each}
      {#each labels(s.points, text) as l (l.key)}
        <text class="value" x={l.x} y={l.y} text-anchor="middle">{l.text}</text>
      {/each}
    {/each}
    {#each series[0]?.points ?? [] as p, i (p.key)}
      {#if (n - 1 - i) % step === 0}
        <text class="axis" x={x(i)} y={H - 4} text-anchor="middle">{labelOf(p.key)}</text>
      {/if}
    {/each}
  </svg>
  {#if series.length > 1}
    <div class="legend">
      {#each series as s, k (k)}
        <span><i style:background={s.color}></i>{s.name}</span>
      {/each}
    </div>
  {/if}
{:else}
  <p class="empty muted small">—</p>
{/if}

<style>
  svg {
    width: 100%;
    height: auto;
    display: block;
    overflow: visible;
  }
  .grid {
    stroke: var(--border);
    stroke-dasharray: 3 3;
  }
  .curve {
    stroke-width: 2;
    stroke-linecap: round;
  }
  .curve.gap {
    stroke-dasharray: 2 5;
    opacity: 0.7;
  }
  .spread {
    stroke-width: 8;
    stroke-linecap: round;
    opacity: 0.3;
  }
  /* Outlined in the card's colour, to read over a line. */
  .value {
    font-size: 10px;
    font-weight: 700;
    fill: var(--text);
    stroke: var(--surface);
    stroke-width: 3px;
    paint-order: stroke;
  }
  .axis {
    font-size: 9px;
    fill: var(--muted);
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    justify-content: center;
    font-size: 0.8rem;
    color: var(--muted);
    margin-top: 4px;
  }
  .legend i {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    margin-right: 4px;
    vertical-align: -1px;
  }
  .empty {
    text-align: center;
    padding: 48px 0;
  }
</style>

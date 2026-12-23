<script lang="ts">
  import { fmtNumber, humanDuration, t } from '../../lib/i18n/index.svelte';
  import { drawing, SPEED_COLOURS, type Drawing } from '../../lib/io/track';
  import TrackMap from './TrackMap.svelte';

  /** A GPX/TCX/FIT trace: the route coloured by speed, its figures, and profiles to slide along. */
  let { bytes }: { bytes: Uint8Array } = $props();

  const PW = 320;
  const PH = 56;

  interface Chart {
    label: string;
    line: string;
    range: string;
  }

  type View = Drawing & { charts: Chart[] };

  function path(dist: number[], total: number, values: (number | null)[], lo: number, span: number): string {
    const parts: string[] = [];
    values.forEach((v, i) => {
      if (v == null) return;
      const x = (dist[i] / total) * PW;
      const y = PH - 3 - ((v - lo) / span) * (PH - 8);
      parts.push(`${parts.length ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`);
    });
    return parts.length > 1 ? parts.join('') : '';
  }

  const km = (m: number) => `${fmtNumber(m / 1000, m < 10000 ? 2 : 1)} ${t('track.km')}`;
  const metres = (m: number) => `${fmtNumber(m, 0)} ${t('track.m')}`;
  const kmh = (ms: number) => `${fmtNumber(ms * 3.6, 1)} ${t('track.kmh')}`;

  /** Computed once when the file is opened. */
  function build(raw: Uint8Array): View | string {
    const d = drawing(raw);
    if (typeof d === 'string') return d;
    const charts: Chart[] = [];
    const { minEle, maxEle, distance } = d.stats;
    if (distance > 0) {
      if (minEle != null && maxEle != null) {
        const ele = d.points.map((p) => p.ele);
        const line = path(d.dist, distance, ele, minEle, Math.max(maxEle - minEle, 10));
        if (line) charts.push({ label: 'altitude', line, range: `${metres(minEle)} – ${metres(maxEle)}` });
      }
      if (d.maxSpeed != null) {
        const top = d.maxSpeed;
        const capped = d.speed.map((v) => (v == null ? null : Math.min(v, top)));
        const line = path(d.dist, distance, capped, 0, top);
        if (line) charts.push({ label: 'speed', line, range: `0 – ${kmh(top)}` });
      }
    }
    return { ...d, charts };
  }

  const view = $derived(build(bytes));
  let cursor = $state<number | null>(null);
  /** The figures and profiles are folded away: the map takes the whole screen. */
  let wide = $state(false);

  /** The kept point closest to a fraction (0..1) of the distance. */
  function at(v: View, fraction: number): number {
    const target = Math.max(0, Math.min(1, fraction)) * v.stats.distance;
    let lo = 0;
    let hi = v.dist.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (v.dist[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && target - v.dist[lo - 1] < v.dist[lo] - target ? lo - 1 : lo;
  }

  function scrub(e: PointerEvent, v: View) {
    if (e.type === 'pointermove' && e.pointerType !== 'mouse' && !e.buttons) return;
    const r = (e.currentTarget as Element).getBoundingClientRect();
    if (r.width) cursor = at(v, (e.clientX - r.left) / r.width);
  }

  function readout(v: View, i: number): string {
    const p = v.points[i];
    const elapsed = v.elapsed[i];
    const speed = v.speed[i];
    return [
      km(v.dist[i]),
      elapsed != null ? humanDuration(0, elapsed) : null,
      speed != null ? kmh(speed) : null,
      p.ele != null ? metres(p.ele) : null,
    ]
      .filter(Boolean)
      .join(' · ');
  }
</script>

<div class="track">
  {#if typeof view === 'string'}
    <p class="muted message">{view === 'empty' ? t('track.empty') : t('track.unsupported')}</p>
  {:else}
    <div class="stage">
      <TrackMap points={view.points} colours={view.colours} {cursor} onpick={(i) => (cursor = i)} />
      <p class="readout small" aria-live="polite" hidden={cursor == null}>
        {cursor != null ? readout(view, cursor) : ''}
      </p>
      {#if view.range}
        <p class="legend small">
          <span>≤ {fmtNumber(view.range[0] * 3.6, 1)}</span>
          <span class="ramp" style:background="linear-gradient(to right, {SPEED_COLOURS.join(', ')})"></span>
          <span>≥ {kmh(view.range[1])}</span>
        </p>
      {/if}
    </div>
    <button type="button" class="fold" aria-expanded={!wide} onclick={() => (wide = !wide)}>
      {wide ? '▴' : '▾'}
      {t('track.details')}
    </button>
    <div class="panel" hidden={wide}>
      {#if view.name}<strong>{view.name}</strong>{/if}
      <dl class="figures">
        <div>
          <dt>{t('track.distance')}</dt>
          <dd>{km(view.stats.distance)}</dd>
        </div>
        {#if view.stats.duration != null}
          <div>
            <dt>{t('track.duration')}</dt>
            <dd>{humanDuration(0, view.stats.duration)}</dd>
          </div>
        {/if}
        {#if view.stats.duration && view.maxSpeed != null}
          <div>
            <dt>{t('track.avgSpeed')}</dt>
            <dd>{kmh(view.stats.distance / (view.stats.duration / 1000))}</dd>
          </div>
          <div>
            <dt>{t('track.maxSpeed')}</dt>
            <dd>{kmh(view.maxSpeed)}</dd>
          </div>
        {/if}
        {#if view.stats.minEle != null}
          <div>
            <dt>{t('track.ascent')}</dt>
            <dd>+{metres(view.stats.ascent)}</dd>
          </div>
          <div>
            <dt>{t('track.descent')}</dt>
            <dd>−{metres(view.stats.descent)}</dd>
          </div>
        {/if}
      </dl>
      {#if view.charts.length}
        {#each view.charts as c (c.label)}
          <div class="chart">
            <p class="small muted">
              <span>{c.label === 'speed' ? t('track.speed') : t('track.altitude')}</span><span>{c.range}</span>
            </p>
            <svg
              viewBox="0 0 {PW} {PH}"
              preserveAspectRatio="none"
              role="img"
              aria-label={c.label === 'speed' ? t('track.speedProfile') : t('track.profile')}
              onpointerdown={(e) => scrub(e, view)}
              onpointermove={(e) => scrub(e, view)}
            >
              <path d="{c.line}L{PW} {PH}L0 {PH}Z" fill="var(--accent, #3b82f6)" fill-opacity="0.16" />
              <path
                d={c.line}
                fill="none"
                stroke="var(--accent, #3b82f6)"
                stroke-width="1.5"
                vector-effect="non-scaling-stroke"
              />
              {#if cursor != null}
                {@const x = (view.dist[cursor] / view.stats.distance) * PW}
                <line x1={x} x2={x} y1="0" y2={PH} stroke="var(--text)" vector-effect="non-scaling-stroke" />
              {/if}
            </svg>
          </div>
        {/each}
        <input
          type="range"
          min="0"
          max="1000"
          value={cursor != null ? (view.dist[cursor] / view.stats.distance) * 1000 : 0}
          oninput={(e) => (cursor = at(view, Number(e.currentTarget.value) / 1000))}
          aria-label={t('track.cursor')}
        />
      {/if}
    </div>
  {/if}
</div>

<style>
  .track {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow-y: auto;
  }
  .message {
    padding: 16px;
  }
  .stage {
    position: relative;
    flex: 1 0 45%;
    min-height: 260px;
  }
  .legend {
    position: absolute;
    left: 8px;
    bottom: 8px;
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    padding: 3px 8px;
    border-radius: var(--radius-sm);
    background: var(--surface);
  }
  .ramp {
    width: 72px;
    height: 8px;
    border-radius: 4px;
  }
  .panel {
    padding: 12px 16px 16px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .figures {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
    gap: 8px;
    margin: 0;
  }
  .figures dt {
    font-size: 0.75rem;
    color: var(--muted, #888);
  }
  .figures dd {
    margin: 0;
    font-weight: 600;
  }
  .readout {
    position: absolute;
    top: 8px;
    left: 8px;
    right: 64px;
    width: fit-content;
    margin: 0;
    padding: 4px 10px;
    border-radius: var(--radius-sm);
    background: var(--surface);
    font-weight: 600;
  }
  .chart p {
    margin: 0;
  }
  .fold {
    border: 0;
    background: var(--surface);
    color: var(--muted);
    font: inherit;
    font-weight: 600;
    min-height: 44px;
    cursor: pointer;
  }
  .panel[hidden] {
    display: none;
  }
  .chart p {
    display: flex;
    justify-content: space-between;
  }
  .chart svg {
    width: 100%;
    height: 56px;
    background: var(--surface-2);
    border-radius: var(--radius-sm);
    touch-action: pan-y;
  }
  input[type='range'] {
    width: 100%;
    min-height: 32px;
  }
</style>

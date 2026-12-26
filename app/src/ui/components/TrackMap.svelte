<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import { mercator, type TrackPoint } from '../../lib/io/track';
  import MapFrame from './MapFrame.svelte';

  /** The route, drawn in SVG and coloured by speed, on a map that moves (`MapFrame`). */
  let {
    points,
    colours,
    cursor = null,
    onpick,
    still = false,
  }: {
    points: TrackPoint[];
    /** One colour per segment (segment i runs from point i to i + 1). */
    colours: string[];
    cursor?: number | null;
    /** A tap on the route. */
    onpick?: (index: number) => void;
    /** A preview: drawn, but not moved. */
    still?: boolean;
  } = $props();

  const world = $derived(points.map(mercator));
  const box = $derived.by(() => {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const [x, y] of world) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
    return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 };
  });
  /** One path per colour, in world units around the route's centre, scaled once by the fit. */
  function paths(fit: number) {
    const by = new Map<string, string>();
    const at = (i: number) =>
      `${((world[i][0] - box.cx) * fit).toFixed(3)} ${((world[i][1] - box.cy) * fit).toFixed(3)}`;
    for (let i = 0; i + 1 < world.length; i++) {
      const c = colours[i];
      by.set(c, `${by.get(c) ?? ''}M${at(i)}L${at(i + 1)}`);
    }
    return [...by];
  }

  let cache: { fit: number; world: unknown; colours: unknown; drawn: [string, string][] } | null = null;
  function fitted(fit: number) {
    if (cache?.fit !== fit || cache.world !== world || cache.colours !== colours)
      cache = { fit, world, colours, drawn: paths(fit) };
    return cache.drawn;
  }

  /** The route point under the finger, within reach of a fingertip. */
  function pick({ x, y, scale }: { x: number; y: number; scale: number }) {
    let best: number | null = null;
    let reach = 32 / scale;
    world.forEach(([px, py], i) => {
      const d = Math.hypot(px - x, py - y);
      if (d < reach) {
        reach = d;
        best = i;
      }
    });
    if (best != null) onpick?.(best);
  }
</script>

<MapFrame {box} label={t('track.label')} {still} ontap={pick}>
  {#snippet marks({ sx, sy, fit, zoom })}
    {const drawn = $derived(fitted(fit))}
    <g transform="translate({sx(box.cx)} {sy(box.cy)}) scale({zoom})" fill="none" stroke-linecap="round">
      <path d={drawn.map(([, d]) => d).join('')} stroke="#fff" stroke-width="8" vector-effect="non-scaling-stroke" />
      {#each drawn as [colour, d] (colour)}
        <path {d} stroke={colour} stroke-width="4.5" vector-effect="non-scaling-stroke" />
      {/each}
    </g>
    {#if world.length}
      <circle cx={sx(world[0][0])} cy={sy(world[0][1])} r="7" fill="#16a34a" stroke="#fff" stroke-width="2.5" />
      {const end = $derived(world[world.length - 1])}
      <circle cx={sx(end[0])} cy={sy(end[1])} r="5" fill="#111" stroke="#fff" stroke-width="2" />
    {/if}
    {#if cursor != null && world[cursor]}
      <circle
        class="cursor"
        cx={sx(world[cursor][0])}
        cy={sy(world[cursor][1])}
        r="9"
        fill="#fff"
        stroke="#111"
        stroke-width="3"
      />
    {/if}
  {/snippet}
</MapFrame>

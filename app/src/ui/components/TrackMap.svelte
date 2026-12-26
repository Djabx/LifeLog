<script lang="ts">
  import { confirmAction } from '../../lib/confirm.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { mercator, type TrackPoint } from '../../lib/io/track';
  import { readJson, writeJson } from '../../lib/local-json';

  /**
   * The route, drawn in SVG and coloured by speed, with drag, pinch and wheel zoom. The
   * OpenStreetMap background is off until the person turns it on: nothing leaves the device before.
   */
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

  const BASEMAP_KEY = 'lifelog.trackMap';
  const TILE = 256;
  const MAX_ZOOM = 19;
  const MARGIN = 24;

  let width = $state(0);
  let height = $state(0);
  const w = $derived(width || 320);
  const h = $derived(height || 360);
  const saved = readJson<{ on?: boolean; agreed?: boolean }>(BASEMAP_KEY, {});
  let basemap = $state(saved.on === true);
  /** The person has read what the background sends, and agreed. */
  let agreed = saved.agreed === true;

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
  /** Pixels per world unit when the whole route fits. */
  const fit = $derived(
    Math.min(
      (w - 2 * MARGIN) / Math.max(box.w, 1e-9),
      (h - 2 * MARGIN) / Math.max(box.h, 1e-9),
      TILE * 2 ** (MAX_ZOOM - 1),
    ),
  );

  /** What the person did to the view: zoom factor over `fit`, and the centre's offset in world units. */
  let zoom = $state(1);
  let dx = $state(0);
  let dy = $state(0);
  const scale = $derived(fit * zoom);
  const cx = $derived(box.cx + dx);
  const cy = $derived(box.cy + dy);
  const sx = (x: number) => (x - cx) * scale + w / 2;
  const sy = (y: number) => (y - cy) * scale + h / 2;

  /** One path per colour, in "fit" pixels around the route's centre: panning only moves the group. */
  const paths = $derived.by(() => {
    const by = new Map<string, string>();
    const at = (i: number) =>
      `${((world[i][0] - box.cx) * fit).toFixed(3)} ${((world[i][1] - box.cy) * fit).toFixed(3)}`;
    for (let i = 0; i + 1 < world.length; i++) {
      const c = colours[i];
      by.set(c, `${by.get(c) ?? ''}M${at(i)}L${at(i + 1)}`);
    }
    return [...by];
  });
  const outline = $derived(paths.map(([, d]) => d).join(''));

  const tiles = $derived.by(() => {
    if (!basemap) return [];
    const z = Math.max(0, Math.min(MAX_ZOOM, Math.round(Math.log2(scale / TILE))));
    const n = 2 ** z;
    const size = scale / n;
    const out: { key: string; url: string; x: number; y: number; size: number }[] = [];
    const first = (centre: number, half: number) => Math.floor((centre - half / scale) * n);
    const last = (centre: number, half: number) => Math.floor((centre + half / scale) * n);
    for (let x = first(cx, w / 2); x <= last(cx, w / 2); x++) {
      for (let y = Math.max(0, first(cy, h / 2)); y <= Math.min(n - 1, last(cy, h / 2)); y++) {
        const wrapped = ((x % n) + n) % n;
        out.push({
          key: `${z}/${x}/${y}`,
          url: `https://tile.openstreetmap.org/${z}/${wrapped}/${y}.png`,
          x: sx(x / n),
          y: sy(y / n),
          size,
        });
      }
    }
    return out;
  });

  async function toggleBasemap() {
    // The first time, say what it sends before anything is asked of OpenStreetMap.
    if (!basemap && !agreed) {
      if (!(await confirmAction(t('track.basemapHelp'), t('track.basemapOn'), false))) return;
      agreed = true;
    }
    basemap = !basemap;
    writeJson(BASEMAP_KEY, { on: basemap, agreed });
  }

  /** Zooms by `factor`, keeping the screen point (px, py) still. */
  function zoomAt(factor: number, px = w / 2, py = h / 2) {
    const next = Math.max(0.5, Math.min(zoom * factor, (TILE * 2 ** MAX_ZOOM) / fit));
    const wx = cx + (px - w / 2) / scale;
    const wy = cy + (py - h / 2) / scale;
    dx = wx - (px - w / 2) / (fit * next) - box.cx;
    dy = wy - (py - h / 2) / (fit * next) - box.cy;
    zoom = next;
  }

  function recentre() {
    zoom = 1;
    dx = dy = 0;
  }

  /** The route point under the finger, within reach of a fingertip. */
  function nearest(px: number, py: number): number | null {
    let best: number | null = null;
    let reach = 32;
    world.forEach(([x, y], i) => {
      const d = Math.hypot(sx(x) - px, sy(y) - py);
      if (d < reach) {
        reach = d;
        best = i;
      }
    });
    return best;
  }

  /** Where and when the single finger went down, to tell a tap from a drag. */
  let tap: { at: [number, number]; moved: boolean } | null = null;
  let lastTap = 0;

  const fingers = new Map<number, [number, number]>();
  const local = (e: PointerEvent | WheelEvent): [number, number] => {
    const r = (e.currentTarget as Element).getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  function down(e: PointerEvent) {
    fingers.set(e.pointerId, local(e));
    tap = fingers.size === 1 ? { at: local(e), moved: false } : null;
    try {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
    } catch {
      /* the pointer is already gone: the drag just ends at the edge */
    }
  }

  function move(e: PointerEvent) {
    const was = fingers.get(e.pointerId);
    if (!was) return;
    const now = local(e);
    if (tap && Math.hypot(now[0] - tap.at[0], now[1] - tap.at[1]) > 8) tap.moved = true;
    const other = [...fingers].find(([id]) => id !== e.pointerId)?.[1];
    fingers.set(e.pointerId, now);
    if (!other) {
      dx -= (now[0] - was[0]) / scale;
      dy -= (now[1] - was[1]) / scale;
      return;
    }
    const before = Math.hypot(was[0] - other[0], was[1] - other[1]);
    const after = Math.hypot(now[0] - other[0], now[1] - other[1]);
    if (before > 0) zoomAt(after / before, (now[0] + other[0]) / 2, (now[1] + other[1]) / 2);
    dx -= (now[0] - was[0]) / 2 / scale;
    dy -= (now[1] - was[1]) / 2 / scale;
  }

  function up(e: PointerEvent) {
    fingers.delete(e.pointerId);
    if (e.type !== 'pointerup' || !tap || tap.moved) return;
    const [x, y] = tap.at;
    tap = null;
    // A second tap right after the first zooms in there.
    if (e.timeStamp - lastTap < 300) zoomAt(2, x, y);
    lastTap = e.timeStamp;
    const i = nearest(x, y);
    if (i != null) onpick?.(i);
  }

  function wheel(e: WheelEvent) {
    e.preventDefault();
    const [x, y] = local(e);
    zoomAt(Math.exp(-e.deltaY / 400), x, y);
  }
</script>

<div class={['map', { still }]} bind:clientWidth={width} bind:clientHeight={height}>
  {#each tiles as tile (tile.key)}
    <!-- Only the app's origin is sent: OpenStreetMap requires a referrer. -->
    <img
      class="tile"
      src={tile.url}
      alt=""
      referrerpolicy="origin"
      draggable="false"
      style:left="{tile.x}px"
      style:top="{tile.y}px"
      style:width="{tile.size + 0.5}px"
      style:height="{tile.size + 0.5}px"
    />
  {/each}
  <svg
    viewBox="0 0 {w} {h}"
    role="img"
    aria-label={t('track.label')}
    onpointerdown={still ? undefined : down}
    onpointermove={still ? undefined : move}
    onpointerup={still ? undefined : up}
    onpointercancel={still ? undefined : up}
    onwheel={still ? undefined : wheel}
  >
    <g transform="translate({sx(box.cx)} {sy(box.cy)}) scale({zoom})" fill="none" stroke-linecap="round">
      <path d={outline} stroke="#fff" stroke-width="8" vector-effect="non-scaling-stroke" />
      {#each paths as [colour, d] (colour)}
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
  </svg>
  {#if !still}
    <div class="tools">
      <button type="button" class="btn small zoom" onclick={() => zoomAt(1.6)} aria-label={t('track.zoomIn')}>
        ＋
      </button>
      <button type="button" class="btn small zoom" onclick={() => zoomAt(1 / 1.6)} aria-label={t('track.zoomOut')}>
        −
      </button>
      <button type="button" class="btn small" onclick={recentre} aria-label={t('track.recentre')}>⌖</button>
      <button
        type="button"
        class={['btn small', { on: basemap }]}
        onclick={toggleBasemap}
        aria-pressed={basemap}
        aria-label={t('track.basemap')}
        title="{t('track.basemap')} — {t('track.basemapHelp')}"
      >
        🗺️
      </button>
    </div>
  {/if}
  {#if basemap && still}
    <!-- The preview is itself a button: no link inside it. -->
    <span class="credit">© OpenStreetMap</span>
  {:else if basemap}
    <a class="credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
      © OpenStreetMap
    </a>
  {/if}
</div>

<style>
  .map {
    position: relative;
    overflow: hidden;
    background: var(--surface-2);
    height: 100%;
    min-height: 240px;
  }
  .map.still {
    min-height: 0;
  }
  .still svg {
    touch-action: auto;
    cursor: pointer;
  }
  /* Fingers pinch: the zoom buttons are for a mouse. */
  @media (pointer: coarse) {
    .zoom {
      display: none;
    }
  }
  .tile {
    position: absolute;
    max-width: none;
    user-select: none;
  }
  svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    touch-action: none;
    cursor: grab;
  }
  .tools {
    position: absolute;
    top: 8px;
    right: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .tools button {
    width: 44px;
    height: 44px;
    padding: 0;
    justify-content: center;
    background: var(--surface);
  }
  .tools button.on {
    outline: 2px solid var(--accent, #3b82f6);
  }
  .credit {
    position: absolute;
    right: 0;
    bottom: 0;
    padding: 1px 6px;
    font-size: 0.7rem;
    background: rgb(255 255 255 / 0.8);
    color: #333;
  }
</style>

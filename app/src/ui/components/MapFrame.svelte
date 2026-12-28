<script lang="ts">
  import type { Snippet } from 'svelte';
  import { confirmAction } from '../../lib/confirm.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { readJson, writeJson } from '../../lib/local-json';

  /**
   * The ground of a map: drag, pinch, wheel and buttons move over `box`, and what is drawn comes
   * from the `marks` snippet. The OpenStreetMap background is off until the person turns it on:
   * nothing leaves the device before.
   */
  let {
    box,
    view = $bindable({ zoom: 1, dx: 0, dy: 0 }),
    label,
    inset = { top: 0, bottom: 0 },
    still = false,
    ontap,
    onmove,
    marks,
  }: {
    /** What the view fits: centre and size, in Web Mercator units (0..1). */
    box: { cx: number; cy: number; w: number; h: number };
    /** What the person did to it: zoom over the fit, and the centre's offset. */
    view?: { zoom: number; dx: number; dy: number };
    label: string;
    /** Pixels covered at the top and bottom by what floats over the map: the box fits between them. */
    inset?: { top: number; bottom: number };
    /** A preview: drawn, but not moved. */
    still?: boolean;
    /** A tap, in screen pixels and in world units. */
    ontap?: (tap: { px: number; py: number; x: number; y: number; scale: number }) => void;
    /** What is on screen, whenever it changes. */
    onmove?: (area: { x0: number; y0: number; x1: number; y1: number; scale: number }) => void;
    marks: Snippet<
      [{ sx: (x: number) => number; sy: (y: number) => number; fit: number; zoom: number; scale: number }]
    >;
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

  /** Pixels per world unit when the whole route fits. */
  const fit = $derived(
    Math.min(
      (w - 2 * MARGIN) / Math.max(box.w, 1e-9),
      (h - inset.top - inset.bottom - 2 * MARGIN) / Math.max(box.h, 1e-9),
      TILE * 2 ** (MAX_ZOOM - 1),
    ),
  );

  const scale = $derived(fit * view.zoom);
  const cx = $derived(box.cx + view.dx);
  const cy = $derived(box.cy + view.dy);
  const sx = (x: number) => (x - cx) * scale + w / 2;
  /** The middle of the uncovered part, where the box's centre goes. */
  const mid = $derived(inset.top + (h - inset.top - inset.bottom) / 2);
  const sy = (y: number) => (y - cy) * scale + mid;

  const tiles = $derived.by(() => {
    if (!basemap) return [];
    const z = Math.max(0, Math.min(MAX_ZOOM, Math.round(Math.log2(scale / TILE))));
    const n = 2 ** z;
    const size = scale / n;
    const out: { key: string; url: string; x: number; y: number; size: number }[] = [];
    const first = (centre: number, half: number) => Math.floor((centre - half / scale) * n);
    const last = (centre: number, half: number) => Math.floor((centre + half / scale) * n);
    for (let x = first(cx, w / 2); x <= last(cx, w / 2); x++) {
      for (let y = Math.max(0, first(cy, mid)); y <= Math.min(n - 1, last(cy, h - mid)); y++) {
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
  function zoomAt(factor: number, px = w / 2, py = mid) {
    // Out as far as the whole world, or half the fit when that is further.
    const next = Math.max(Math.min(0.5, TILE / fit), Math.min(view.zoom * factor, (TILE * 2 ** MAX_ZOOM) / fit));
    const wx = cx + (px - w / 2) / scale;
    const wy = cy + (py - mid) / scale;
    view = {
      zoom: next,
      dx: wx - (px - w / 2) / (fit * next) - box.cx,
      dy: wy - (py - mid) / (fit * next) - box.cy,
    };
  }

  function recentre() {
    view = { zoom: 1, dx: 0, dy: 0 };
  }

  /** Where and when the single finger went down, to tell a tap from a drag. */
  let tap: { at: [number, number]; moved: boolean } | null = null;
  let lastTap = 0;

  /** Moves the view by screen pixels. */
  function pan(x: number, y: number) {
    view = { zoom: view.zoom, dx: view.dx - x / scale, dy: view.dy - y / scale };
  }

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
      pan(now[0] - was[0], now[1] - was[1]);
      return;
    }
    const before = Math.hypot(was[0] - other[0], was[1] - other[1]);
    const after = Math.hypot(now[0] - other[0], now[1] - other[1]);
    if (before > 0) zoomAt(after / before, (now[0] + other[0]) / 2, (now[1] + other[1]) / 2);
    pan((now[0] - was[0]) / 2, (now[1] - was[1]) / 2);
  }

  function up(e: PointerEvent) {
    fingers.delete(e.pointerId);
    if (e.type !== 'pointerup' || !tap || tap.moved) return;
    const [x, y] = tap.at;
    tap = null;
    // A second tap right after the first zooms in there.
    if (e.timeStamp - lastTap < 300) zoomAt(2, x, y);
    lastTap = e.timeStamp;
    ontap?.({ px: x, py: y, x: cx + (x - w / 2) / scale, y: cy + (y - mid) / scale, scale });
  }

  function wheel(e: WheelEvent) {
    e.preventDefault();
    const [x, y] = local(e);
    zoomAt(Math.exp(-e.deltaY / 400), x, y);
  }

  /** The same without a pointer: the arrows move, + and − zoom, Enter takes what is under the centre mark. */
  function key(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    // Short enough that no place dot or stretch falls between two steps (`tap` in Routes.svelte).
    const step = 30;
    if (e.key === 'ArrowLeft') pan(step, 0);
    else if (e.key === 'ArrowRight') pan(-step, 0);
    else if (e.key === 'ArrowUp') pan(0, step);
    else if (e.key === 'ArrowDown') pan(0, -step);
    else if (e.key === '+' || e.key === '=') zoomAt(1.6);
    else if (e.key === '-') zoomAt(1 / 1.6);
    else if (e.key === 'Enter') ontap?.({ px: w / 2, py: mid, x: cx, y: cy, scale });
    else return;
    e.preventDefault();
  }
  const uid = $props.id();

  $effect(() => {
    onmove?.({
      x0: cx - w / 2 / scale,
      y0: cy - mid / scale,
      x1: cx + w / 2 / scale,
      y1: cy + (h - mid) / scale,
      scale,
    });
  });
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
  <!-- An application, not an image, once it takes the focus and the arrow keys. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <svg
    viewBox="0 0 {w} {h}"
    role={still ? 'img' : 'application'}
    aria-label={label}
    aria-describedby={still ? undefined : `${uid}-keys`}
    tabindex={still ? undefined : 0}
    onkeydown={still ? undefined : key}
    onpointerdown={still ? undefined : down}
    onpointermove={still ? undefined : move}
    onpointerup={still ? undefined : up}
    onpointercancel={still ? undefined : up}
    onwheel={still ? undefined : wheel}
  >
    {@render marks({ sx, sy, fit, zoom: view.zoom, scale })}
  </svg>
  {#if !still}
    <span class="aim" style:top="{mid}px" aria-hidden="true"></span>
    <span class="sr-only" id="{uid}-keys">{t('track.keys')}</span>
    <div class="tools">
      <button type="button" class="btn small" onclick={() => zoomAt(1.6)} aria-label={t('track.zoomIn')}> ＋ </button>
      <button type="button" class="btn small" onclick={() => zoomAt(1 / 1.6)} aria-label={t('track.zoomOut')}>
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
  svg:focus-visible {
    outline: 3px solid var(--accent);
    outline-offset: -3px;
  }
  /* What Enter takes, shown only to who moves the map with the keyboard. */
  .aim {
    display: none;
    position: absolute;
    left: 50%;
    width: 28px;
    height: 28px;
    transform: translate(-50%, -50%);
    border: 3px solid #1d1838;
    border-radius: 50%;
    box-shadow:
      0 0 0 2px #fff,
      inset 0 0 0 2px #fff;
    pointer-events: none;
  }
  svg:focus-visible ~ .aim {
    display: block;
  }
  .tools {
    position: absolute;
    top: var(--tools-top, 8px);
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

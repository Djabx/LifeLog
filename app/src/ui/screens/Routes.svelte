<script module lang="ts">
  /** What was on screen, so that coming back from an outing finds the map as it was. */
  const fresh = () => ({
    /** The only tile shown, or '' for all. */
    tile: '',
    /** 'all', '12m' or a year. */
    period: 'all',
    /** A month of that year (1 to 12), or 0 for the whole year. */
    month: 0,
    view: { zoom: 1, dx: 0, dy: 0 },
    box: null as { cx: number; cy: number; w: number; h: number } | null,
  });
  const kept = fresh();

  export function forgetRoutesView() {
    Object.assign(kept, fresh());
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { fileBytes } from '../../lib/attach';
  import { db } from '../../lib/db/client';
  import type { Attachment } from '../../lib/db/attachments';
  import type { Heat, Here, Place, RouteFilter, RouteSummary } from '../../lib/db/route-map';
  import { fmtDate, fmtNumber, fmtShortDate, humanDuration, locale, t } from '../../lib/i18n/index.svelte';
  import { CELLS, routeLines } from '../../lib/io/route-cells';
  import { parseTrack, trackStats } from '../../lib/io/track';
  import { back, go } from '../../lib/router.svelte';
  import MapFrame from '../components/MapFrame.svelte';

  /** Every route on one map, coloured by how many outings went along each stretch (ADR 0088). */

  /** From once to most often. */
  const HEAT = ['#8f7bd8', '#5b3df5', '#c2378f', '#f0582b', '#ffa800'];
  const FIRST = 3;
  /** Below this many pixels for an area of 2^9 cells (about 14 km), a town's routes are too small to see. */
  const FAR = 90;

  let summary = $state.raw<RouteSummary | null>(null);
  let heat = $state.raw<{ rows: Heat[]; coarse: number }>({ rows: [], coarse: 0 });
  let tile = $state(kept.tile);
  let period = $state(kept.period);
  let month = $state(kept.month);
  let view = $state.raw(kept.view);
  let box = $state.raw(kept.box);
  let places = $state.raw<Place[]>([]);
  let scale = $state.raw(Infinity);
  const far = $derived((scale * 512) / CELLS < FAR);
  let reading = $state<{ done: number; total: number } | null>(null);
  let away = $state(0);
  let here = $state.raw<(Here & { x: number; y: number }) | null>(null);
  let all = $state(false);
  let area: { x0: number; y0: number; x1: number; y1: number; scale: number } | null = null;
  let gone = false;

  /** The bounds of the chosen period, in local time. */
  function filter(): RouteFilter {
    const now = new Date();
    let since: Date | null = null;
    let until: Date | null = null;
    if (period === '12m') since = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());
    else if (period !== 'all') {
      const year = Number(period);
      since = new Date(year, month ? month - 1 : 0, 1);
      until = month ? new Date(year, month, 1) : new Date(year + 1, 0, 1);
    }
    return { tile: tile || null, since: since?.toISOString() ?? null, until: until?.toISOString() ?? null };
  }

  const months = $derived(
    Array.from({ length: 12 }, (_, m) =>
      new Intl.DateTimeFormat(locale(), { month: 'long' }).format(new Date(2026, m, 1)),
    ),
  );

  let asked = 0;
  /** The stretches of what is on screen, plus a screen's half around it so that a drag shows no hole. */
  async function draw() {
    if (!area) return;
    const mine = ++asked;
    const { x0, y0, x1, y1, scale } = area;
    // Cells no smaller than 4 pixels.
    const coarse = Math.max(0, Math.ceil(Math.log2((4 * CELLS) / scale)));
    const mx = (x1 - x0) / 2;
    const my = (y1 - y0) / 2;
    const rows = await db.call(
      'routeHeat',
      filter(),
      {
        x0: Math.floor((x0 - mx) * CELLS),
        y0: Math.floor((y0 - my) * CELLS),
        x1: Math.ceil((x1 + mx) * CELLS),
        y1: Math.ceil((y1 + my) * CELLS),
      },
      coarse,
    );
    if (mine === asked) heat = { rows, coarse };
  }

  let pause: ReturnType<typeof setTimeout> | undefined;
  function moved(next: NonNullable<typeof area>) {
    const first = !area;
    area = next;
    scale = next.scale;
    clearTimeout(pause);
    pause = setTimeout(draw, first ? 0 : 150);
  }

  let refreshed = 0;
  async function refresh() {
    const mine = ++refreshed;
    const s = await db.call('routeSummary', filter());
    const found = await db.call('routePlaces', filter());
    // Another choice was made meanwhile: its own reading is on the way.
    if (mine !== refreshed) return;
    // A kept choice whose last outing was deleted meanwhile falls back to everything.
    const noTile = tile !== '' && !s.tiles.some((x) => x.id === tile);
    const noYear = Number(period) > 0 && !s.years.includes(Number(period));
    if (noTile || noYear) {
      if (noTile) tile = '';
      if (noYear) {
        period = 'all';
        month = 0;
      }
      return refresh();
    }
    summary = s;
    places = found;
    // Follow what is being read or chosen, as long as the person has not moved the map.
    const untouched = view.zoom === 1 && view.dx === 0 && view.dy === 0;
    if (s.bounds && (!box || untouched)) frame(s.bounds);
    await draw();
  }

  function frame(b: NonNullable<RouteSummary['bounds']>) {
    box = {
      cx: (b.x0 + b.x1 + 1) / 2 / CELLS,
      cy: (b.y0 + b.y1 + 1) / 2 / CELLS,
      w: (b.x1 - b.x0 + 1) / CELLS,
      h: (b.y1 - b.y0 + 1) / CELLS,
    };
    view = { zoom: 1, dx: 0, dy: 0 };
  }

  /** Reads the files not read yet, one at a time. */
  async function read(files: Attachment[]) {
    reading = { done: 0, total: files.length };
    // Each look goes through every step read so far: twice as far apart each time.
    let next = 25;
    for (const file of files) {
      if (gone) return;
      const bytes = await fileBytes(file);
      if (bytes === 'away') away++;
      else if (typeof bytes !== 'string') {
        let points: ReturnType<typeof parseTrack>['points'] = [];
        try {
          points = parseTrack(bytes).points;
        } catch {
          /* no position in it: recorded empty, so it is not read again */
        }
        const stats = points.length ? trackStats(points) : null;
        await db.call('addRoute', file.sha256, routeLines(points), stats?.distance ?? null, stats?.duration ?? null);
      }
      reading = { done: reading.done + 1, total: files.length };
      if (reading.done === next) {
        next *= 2;
        await refresh();
      }
    }
    reading = null;
    await refresh();
  }

  onMount(() => {
    void (async () => {
      const files = await db.call('routesToRead');
      // The map frames what was read: wait for all of it unless there is already a frame.
      if (!files.length || box) await refresh();
      if (files.length) await read(files);
    })();
    return () => {
      gone = true;
      clearTimeout(pause);
    };
  });

  $effect(() => {
    Object.assign(kept, { tile, period, month, view, box });
  });

  /** A new choice goes to where its outings are, even from a map that was moved. */
  function choose() {
    here = null;
    view = { zoom: 1, dx: 0, dy: 0 };
    void refresh();
  }

  const middle = ({ bounds: b }: Place): [number, number] => [
    (b.x0 + b.x1 + 1) / 2 / CELLS,
    (b.y0 + b.y1 + 1) / 2 / CELLS,
  ];

  /** The dots: places that would cover each other at this scale make one. */
  const dots = $derived.by(() => {
    const out: Place[] = [];
    for (const { bounds, outings } of far ? places : []) {
      const [x, y] = middle({ bounds, outings });
      const near = out.find((d) => Math.hypot(middle(d)[0] - x, middle(d)[1] - y) * scale < 44);
      if (!near) out.push({ bounds: { ...bounds }, outings });
      else {
        near.outings += outings;
        near.bounds = {
          x0: Math.min(near.bounds.x0, bounds.x0),
          y0: Math.min(near.bounds.y0, bounds.y0),
          x1: Math.max(near.bounds.x1, bounds.x1),
          y1: Math.max(near.bounds.y1, bounds.y1),
        };
      }
    }
    return out;
  });

  async function tap({ x, y, scale }: { x: number; y: number; scale: number }) {
    // From far away, a tap on a place goes there.
    const hit = dots.find((p) => Math.hypot(middle(p)[0] - x, middle(p)[1] - y) * scale < 28);
    if (hit) {
      here = null;
      frame(hit.bounds);
      return;
    }
    // About a fingertip around the tap.
    const r = 22 / scale;
    const found = await db.call(
      'routesHere',
      filter(),
      {
        x0: Math.floor((x - r) * CELLS),
        y0: Math.floor((y - r) * CELLS),
        x1: Math.floor((x + r) * CELLS),
        y1: Math.floor((y + r) * CELLS),
      },
      1000,
    );
    all = false;
    here = { ...found, x, y };
  }

  const most = $derived(heat.rows.reduce((m, r) => Math.max(m, r[4]), 1));
  const level = (n: number) =>
    Math.min(HEAT.length - 1, Math.floor((Math.log(n) / Math.log(Math.max(most, 5))) * (HEAT.length - 1) + 1e-9));

  /** One path per level, in "fit" pixels around the frame's centre: panning only moves the group. */
  let cache: { fit: number; rows: Heat[]; box: unknown; drawn: string[] } | null = null;
  function paths(fit: number) {
    if (cache?.fit !== fit || cache.rows !== heat.rows || cache.box !== box) {
      const size = 2 ** heat.coarse / CELLS;
      const at = (x: number, y: number) =>
        `${(((x + 0.5) * size - box!.cx) * fit).toFixed(2)} ${(((y + 0.5) * size - box!.cy) * fit).toFixed(2)}`;
      const drawn = HEAT.map(() => '');
      for (const [ax, ay, bx, by, n] of heat.rows) drawn[level(n)] += `M${at(ax, ay)}L${at(bx, by)}`;
      cache = { fit, rows: heat.rows, box, drawn };
    }
    return cache.drawn;
  }

  const outings = (n: number) => (n === 1 ? t('routes.outing') : t('routes.outings', { n }));
  const km = (m: number) => t('routes.km', { n: fmtNumber(m / 1000, m < 10_000 ? 1 : 0) });
</script>

<div class="routes">
  {#if box}
    <div class="ground">
      <MapFrame {box} bind:view inset={{ top: 120, bottom: 100 }} label={t('routes.label')} ontap={tap} onmove={moved}>
        {#snippet marks({ sx, sy, fit, zoom })}
          <g transform="translate({sx(box!.cx)} {sy(box!.cy)}) scale({zoom})" fill="none" stroke-linecap="round">
            {#each paths(fit) as d, i (i)}
              <path {d} stroke={HEAT[i]} stroke-width={3 + i} vector-effect="non-scaling-stroke" />
            {/each}
          </g>
          {#each dots as place (`${place.bounds.x0},${place.bounds.y0}`)}
            {const at = $derived(middle(place))}
            <g class="place" transform="translate({sx(at[0])} {sy(at[1])})">
              <circle r="18" fill="#5b3df5" stroke="#fff" stroke-width="3" />
              <text text-anchor="middle" dy="0.35em" fill="#fff" font-size="13" font-weight="700">
                {place.outings}
              </text>
            </g>
          {/each}
          {#if here}
            <circle cx={sx(here.x)} cy={sy(here.y)} r="16" fill="none" stroke="#fff" stroke-width="6" />
            <circle class="spot" cx={sx(here.x)} cy={sy(here.y)} r="16" fill="none" stroke="#1d1838" stroke-width="3" />
          {/if}
        {/snippet}
      </MapFrame>
    </div>
  {/if}

  <header>
    <div class="line">
      <button type="button" class="btn round" onclick={back} aria-label={t('common.back')}>←</button>
      <h1>{t('routes.title')}</h1>
    </div>
    {#if summary?.tiles.length}
      <div class="line filters">
        <select class="btn" bind:value={tile} onchange={choose} aria-label={t('routes.sport')}>
          <option value="">{t('routes.sport.all')}</option>
          {#each summary.tiles as sport (sport.id)}
            <option value={sport.id}>{sport.icon ?? ''} {sport.name}</option>
          {/each}
        </select>
        <select
          class="btn"
          bind:value={period}
          onchange={() => {
            month = 0;
            choose();
          }}
          aria-label={t('routes.period')}
        >
          <option value="all">{t('routes.period.all')}</option>
          <option value="12m">{t('routes.period.12m')}</option>
          {#each summary.years as year (year)}
            <option value={String(year)}>{year}</option>
          {/each}
        </select>
        {#if period !== 'all' && period !== '12m'}
          <select class="btn" bind:value={month} onchange={choose} aria-label={t('routes.month')}>
            <option value={0}>{t('routes.month.all')}</option>
            {#each months as name, m (m)}
              <option value={m + 1}>{name}</option>
            {/each}
          </select>
        {/if}
      </div>
    {/if}
  </header>

  <section class="sheet" aria-live="polite">
    {#if reading}
      <p class="muted small" role="status">{t('routes.reading', { done: reading.done, total: reading.total })}</p>
    {/if}
    {#if away}<p class="muted small">{t('routes.away', { n: away })}</p>{/if}
    {#if here}
      <div class="head">
        <strong>
          {here.total === 0
            ? t('routes.nothingHere')
            : here.total === 1
              ? t('routes.here.one')
              : t('routes.here', { n: here.total })}
        </strong>
        <button type="button" class="icon-btn" onclick={() => (here = null)} aria-label={t('common.close')}>✕</button>
      </div>
      {#if here.first}<p class="muted small">{t('routes.first', { date: fmtDate(here.first) })}</p>{/if}
      <ul>
        {#each all ? here.outings : here.outings.slice(0, FIRST) as o (o.event_id)}
          <li>
            <button type="button" onclick={() => go(`t/${o.tile_id}/e/${o.event_id}`)}>
              <span class="icon" aria-hidden="true">{o.icon ?? '📍'}</span>
              <span class="grow">
                <strong>{fmtShortDate(Date.parse(o.occurred_at))}</strong>
                <span class="muted small">
                  {[o.distance != null ? km(o.distance) : null, o.duration ? humanDuration(0, o.duration) : null]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              <span aria-hidden="true">›</span>
            </button>
          </li>
        {/each}
      </ul>
      {#if !all && here.outings.length > FIRST}
        <button type="button" class="btn small" onclick={() => (all = true)}>
          {t('routes.seeAll', { n: here.total })}
        </button>
      {/if}
    {:else if summary && summary.outings}
      <strong>{outings(summary.outings)} · {km(summary.distance)}</strong>
      {#if !far}
        <div class="legend muted small">
          <span>{t('routes.legend.one')}</span>
          <span class="scale" style:background="linear-gradient(90deg, {HEAT.join(', ')})"></span>
          <span>{t('routes.legend.many', { n: Math.max(most, 5) })}</span>
        </div>
      {/if}
    {:else if summary && !reading}
      <p class="muted">{t('routes.empty')}</p>
    {/if}
  </section>
</div>

<style>
  .routes {
    position: fixed;
    inset: 0;
    background: var(--surface-2);
  }
  .ground {
    position: absolute;
    inset: 0;
    --tools-top: calc(124px + env(safe-area-inset-top));
  }
  header {
    position: absolute;
    top: env(safe-area-inset-top);
    left: 0;
    right: 0;
    padding: 12px 12px 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    pointer-events: none;
  }
  .line {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .line > * {
    pointer-events: auto;
    flex: none;
    box-shadow: var(--shadow);
  }
  .filters {
    flex-wrap: wrap;
  }
  .btn {
    min-height: 44px;
    border-radius: 999px;
  }
  select.btn {
    width: auto;
    field-sizing: content;
    padding: 0 12px;
  }
  .btn {
    background: var(--surface);
  }
  .round {
    width: 44px;
    padding: 0;
  }
  h1 {
    margin: 0;
    padding: 7px 16px;
    border-radius: 999px;
    background: var(--surface);
    font-size: 1.15rem;
  }
  .sheet {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    max-width: 640px;
    max-height: 55%;
    margin: 0 auto;
    overflow-y: auto;
    padding: 14px 18px calc(18px + env(safe-area-inset-bottom));
    border-radius: var(--radius) var(--radius) 0 0;
    background: var(--surface);
    box-shadow: var(--shadow);
  }
  .sheet:empty {
    display: none;
  }
  .sheet p {
    margin: 0 0 4px;
  }
  .head,
  .legend {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .scale {
    flex: 1;
    height: 8px;
    border-radius: 8px;
  }
  ul {
    list-style: none;
    margin: 8px 0;
    padding: 0;
  }
  li button {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 52px;
    padding: 6px 0;
    border: 0;
    border-top: 1px solid var(--border);
    background: none;
    text-align: left;
    cursor: pointer;
  }
  li .grow {
    display: flex;
    flex-direction: column;
  }
  .icon {
    font-size: 1.5rem;
  }
</style>

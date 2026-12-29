<script lang="ts">
  import { chipPref } from '../../lib/chip-pref.svelte';
  import Welcome from '../components/Welcome.svelte';
  import { memoryWarning } from '../../lib/storage';
  import { sync } from '../../lib/sync/sync.svelte';
  import { app, clock, tileView, type TileView } from '../../lib/state.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { go } from '../../lib/router.svelte';
  import { db } from '../../lib/db/client';
  import type { EventHits } from '../../lib/db/search';
  import { closeHomeSearch, homeSearch } from '../../lib/home-search.svelte';
  import EventHitList from '../components/EventHitList.svelte';
  import CompactRow from '../components/CompactRow.svelte';
  import TileCard from '../components/TileCard.svelte';
  import EventDialog from '../components/EventDialog.svelte';
  import SyncBadge from '../components/SyncBadge.svelte';
  import SelectionBar from '../components/SelectionBar.svelte';
  import { tick } from 'svelte';
  import { flip } from 'svelte/animate';
  import { cubicOut } from 'svelte/easing';
  import { connectorText, originLabels } from '../../lib/origin';
  import { lookOf } from '../../lib/sources.svelte';
  import { tagIcon } from '../../lib/domain/source-tags';
  import {
    defaultViewMode,
    EVERYTHING,
    FAVORITES,
    UNTAGGED,
    tagNames,
    definedTags,
    showsUntagged,
    inView,
    resolveView,
    searchTiles,
    defaultSort,
    SORT_MODES,
    sortTiles,
    splitHome,
    type HomeMode,
    type HomeView,
    type SortMode,
  } from '../../lib/domain/groups';
  import { tileSize } from '../../lib/domain/tile';
  import { moveTo, slotAt, type Slot } from '../../lib/domain/reorder';
  import { haptic, prefersReducedMotion } from '../../lib/haptics';
  import type { LifeEvent } from '../../lib/types';
  import { sideScroll } from '../../lib/side-scroll';

  let lifted = $state<string | null>(null);
  let liveOrder = $state<string[]>([]);
  /** Order kept on screen until the save comes back (no jump). */
  let settling = $state(false);
  const allViews = $derived(app.tiles.map((tr) => tileView(tr, clock.now)));
  /** During a drag-and-drop, the tiles follow the order in progress. */
  const views = $derived(
    lifted || settling
      ? liveOrder.map((id) => allViews.find((v) => v.tile.id === id)).filter((v) => v !== undefined)
      : allViews,
  );
  const GROUP_KEY = 'lifelog.homeGroup';
  /** The chip selected on the home screen, remembered on this device (nothing stored = default). */
  let chosen = $state<string | null>(typeof localStorage === 'undefined' ? null : localStorage.getItem(GROUP_KEY));
  const groups = $derived(tagNames(app.tiles, app.tagRows));
  const hasPinned = $derived(app.tiles.some((tr) => tr.pinned === 1));
  const hasUntagged = $derived(showsUntagged(app.tiles));
  /** A chip that no longer exists falls back to the default. */
  const home = $derived(resolveView(chosen, groups, hasPinned, hasUntagged));
  const homeKey = $derived(
    home.kind === 'favorites'
      ? FAVORITES
      : home.kind === 'all'
        ? EVERYTHING
        : home.kind === 'untagged'
          ? UNTAGGED
          : home.name,
  );
  /** The home chips, in order. The same list feeds the filter bar and the quick ticks in Organize. */
  const chips = $derived.by(() => {
    const tiles = allViews.map((v) => v.tile);
    const list: { key: string; view: HomeView; label: string; icon: string; count: number; on: boolean }[] = [];
    const add = (key: string, view: HomeView, label: string, icon: string) =>
      list.push({
        key,
        view,
        label,
        icon,
        count: inView(tiles, view).length,
        on: home.kind === view.kind && (view.kind !== 'tag' || (home.kind === 'tag' && home.name === view.name)),
      });
    if (hasPinned) add(FAVORITES, { kind: 'favorites' }, t('dash.favorites'), '⭐');
    for (const g of groups) add(g, { kind: 'tag', name: g }, g, tagIcon(g, t, lookOf));
    if (hasUntagged) add(UNTAGGED, { kind: 'untagged' }, t('dash.untagged'), '');
    add(EVERYTHING, { kind: 'all' }, t('dash.all'), '');
    return list;
  });
  const visible = $derived.by(() => {
    const ids = new Set(
      inView(
        views.map((v) => v.tile),
        home,
      ).map((tr) => tr.id),
    );
    const shown = views.filter((v) => ids.has(v.tile.id));
    // While a tile is being dragged the order is the manual one in progress.
    return lifted || settling ? shown : sortTiles(shown, sort);
  });
  const MODE_KEY = 'lifelog.homeModes';
  /** Tiles or list, per chip (remembered on this device). Missing: a default by chip. */
  const modes = chipPref<HomeMode>(MODE_KEY);
  const mode = $derived<HomeMode>(modes.get(homeKey) ?? defaultViewMode(home, inView(app.tiles, home)));
  function pickMode(m: HomeMode) {
    modes.set(homeKey, m);
  }
  const SORT_KEY = 'lifelog.homeSorts';
  /** The sort per chip (remembered on this device). Missing: a default by display mode. */
  const sorts = chipPref<SortMode>(SORT_KEY);
  const sort = $derived<SortMode>(sorts.get(homeKey) ?? defaultSort(mode));
  function pickSort(e: Event) {
    sorts.set(homeKey, (e.currentTarget as HTMLSelectElement).value as SortMode);
  }
  // ---------- « Organiser »: tick tiles to act on several at once ----------
  let picked = $state<string[]>([]);
  function toggle(id: string) {
    picked = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
  }
  function stopSelecting() {
    picked = [];
  }
  function pickAll(on: boolean) {
    picked = on ? order.filter((id) => byId.has(id)) : [];
  }
  /** Ticks every tile a home chip shows, on top of what is ticked already. */
  function pickChip(view: HomeView) {
    const ids = new Set(inView(app.tiles, view).map((tr) => tr.id));
    picked = [...new Set([...picked, ...order.filter((id) => ids.has(id) && byId.has(id))])];
  }
  // ---------- search: filters live over every group (all local, so it works offline) ----------
  const searching = $derived(homeSearch.open);
  const query = $derived(homeSearch.query);
  const searchActive = $derived(searching && query.trim() !== '');
  /** Where each tile's entries come from, so « apple » or « github » finds them even outside a group. */
  let samples = $state.raw(new Map<string, { source: string }[]>());
  $effect(() => {
    if (!searchActive) return;
    void app.rev;
    void db.call('originSamples').then((rows) => {
      const by = new Map<string, { source: string }[]>();
      for (const r of rows) by.set(r.tile_id, [...(by.get(r.tile_id) ?? []), r]);
      samples = by;
    });
  });
  const originText = $derived(
    searchActive
      ? new Map(
          views.map((v) => [v.tile.id, originLabels(samples.get(v.tile.id) ?? [], connectorText, lookOf).join(' ')]),
        )
      : new Map<string, string>(),
  );
  const found = $derived(
    searchActive
      ? views.filter((v) => searchTiles([v.tile], query, () => originText.get(v.tile.id) ?? '').length > 0)
      : [],
  );
  function openSearch() {
    homeSearch.open = true;
  }
  const closeSearch = closeHomeSearch;

  // The events are asked to the database a moment after the last keystroke.
  let hits = $state.raw<EventHits & { query: string }>({ events: [], more: false, query: '' });
  $effect(() => {
    const asked = query;
    const limit = homeSearch.limit;
    void app.rev;
    if (!searchActive) return;
    let stale = false;
    const timer = setTimeout(async () => {
      const found = await db.call('searchEvents', asked, limit);
      if (!stale) hits = { ...found, query: asked };
    }, 200);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  });
  const tileById = $derived(new Map([...app.tiles, ...app.archived].map((tr) => [tr.id, tr])));
  const answered = $derived(searchActive && hits.query === query);
  // Back from an event: the results are where they were left.
  let returning = homeSearch.opened;
  homeSearch.opened = null;
  // Coming from anywhere else, the home screen starts without a search.
  const back = !!returning;
  if (!back) closeHomeSearch();
  $effect(() => {
    const from = returning;
    if (!from || !answered) return;
    returning = null;
    void tick().then(() => {
      window.scrollTo(0, from.scroll);
      document.querySelector<HTMLElement>(`[data-hit="${from.id}"]`)?.focus({ preventScroll: true });
    });
  });
  /** A past entry opens on its reading page; one still to come or running, on its form. */
  function openHit(e: LifeEvent) {
    const view = views.find((v) => v.tile.id === e.tile_id);
    const running = !!view?.span && !e.ended_at;
    if (running || Date.parse(e.ended_at ?? e.occurred_at) > clock.now) {
      if (view) logging = { view, event: e };
      else go(`t/${e.tile_id}`);
      return;
    }
    homeSearch.opened = { id: e.id, scroll: window.scrollY };
    go(`t/${e.tile_id}/e/${e.id}`);
  }
  const layout = $derived(searchActive ? { tiles: [], rows: found } : splitHome(visible, mode));
  const tileViews = $derived(layout.tiles);
  const rowViews = $derived(layout.rows);
  function pickGroup(g: string) {
    chosen = g;
    try {
      localStorage.setItem(GROUP_KEY, g);
    } catch {
      /* private mode */
    }
  }
  let logging = $state<{ view: TileView; mode?: 'done' | 'plan' | 'stop'; event?: LifeEvent } | null>(null);

  // ---------- reordering ----------
  let reordering = $state(false);

  /** The map of every route has its button once an entry has a trace. */
  let mapped = $state(false);
  $effect(() => {
    void app.tiles;
    void db.call('hasRoutes').then((any) => (mapped = any));
  });
  /** Order being edited (ids). */
  let order = $state<string[]>([]);
  let dragging = $state<string | null>(null);
  const byId = $derived(new Map(app.tiles.map((tr) => [tr.id, tr])));

  /** Temporary view sort in « Organiser »: only changes what is shown (nothing is saved unless the order is kept). */
  let orgSort = $state<SortMode>('manual');
  const shownOrder = $derived.by(() => {
    if (orgSort === 'manual') return order;
    const viewOf = new Map(allViews.map((v) => [v.tile.id, v]));
    return sortTiles(
      order.map((id) => viewOf.get(id)).filter((v) => v !== undefined),
      orgSort,
    ).map((v) => v.tile.id);
  });
  async function keepSorted() {
    order = [...shownOrder];
    orgSort = 'manual';
    await save();
  }

  function startReorder() {
    order = app.tiles.map((tr) => tr.id);
    orgSort = 'manual';
    reordering = true;
  }

  async function save() {
    const current = app.tiles.map((tr) => tr.id);
    if (order.some((id, i) => id !== current[i])) await db.write('reorderTiles', $state.snapshot(order));
  }

  async function finishReorder() {
    await save();
    reordering = false;
    picked = [];
  }

  function move(id: string, delta: number) {
    const i = order.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    order = next;
    void save();
  }

  /** Drag-and-drop with the mouse or a finger, by the handle. */
  function grab(e: PointerEvent, id: string) {
    e.preventDefault();
    dragging = id;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function drag(e: PointerEvent) {
    if (!dragging) return;
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-id]');
    const target = over?.dataset.id;
    if (!target || target === dragging) return;
    const next = order.filter((x) => x !== dragging);
    next.splice(order.indexOf(target), 0, dragging);
    order = next;
  }

  // ---------- home grid drag and drop: long press, then drag ----------
  const HOLD_MS = 400;
  /** Movement allowed during the long press: beyond it, the finger is scrolling. */
  const SLOP = 10;
  /** Distance from the top/bottom of the screen where the page scrolls by itself. */
  const EDGE = 72;
  const reduceMotion = prefersReducedMotion();
  const FLIP_MS = reduceMotion ? 0 : 220;
  const DROP_MS = reduceMotion ? 0 : 200;

  let grid = $state<HTMLElement>();
  let press: { id: string; x: number; y: number; timer: ReturnType<typeof setTimeout>; pointer: number } | null = null;
  /** The tile being held, before the long press completes (it sinks a little). */
  let pressing = $state<string | null>(null);
  /** Floating copy of the lifted tile that follows the pointer (fixed position, in px). */
  let ghost = $state<{ x: number; y: number; w: number; h: number; dropping: boolean } | null>(null);
  /** Where the pointer grabbed the tile, from the tile's top-left corner. */
  let grabOffset = { x: 0, y: 0 };
  let pointer = { x: 0, y: 0 };
  /** Last tile we swapped with: no swap back until the pointer leaves it (no flicker between tiles of different sizes). */
  let lastSwap: string | null = null;
  let scrollFrame = 0;
  /** Keeps the release after a move from opening the tile. */
  let swallowClick = false;
  const liftedView = $derived(lifted ? allViews.find((v) => v.tile.id === lifted) : undefined);

  function cellOf(id: string): HTMLElement | undefined {
    return grid?.querySelector<HTMLElement>(`.cell[data-cell="${CSS.escape(id)}"]`) ?? undefined;
  }

  /** Layout boxes of the cells, ignoring the running FLIP transforms, in viewport px. */
  function slots(): Slot[] {
    if (!grid) return [];
    const box = grid.getBoundingClientRect();
    return [...grid.querySelectorAll<HTMLElement>('.cell[data-cell]')].map((el) => ({
      id: el.dataset.cell!,
      left: box.left + el.offsetLeft,
      top: box.top + el.offsetTop,
      width: el.offsetWidth,
      height: el.offsetHeight,
    }));
  }

  function tileDown(e: PointerEvent) {
    if (e.button !== 0 || lifted) return;
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-cell]')?.dataset.cell;
    if (!id) return;
    const pointerId = e.pointerId;
    pointer = { x: e.clientX, y: e.clientY };
    pressing = id;
    press = { id, x: e.clientX, y: e.clientY, pointer: pointerId, timer: setTimeout(() => lift(pointerId), HOLD_MS) };
  }

  function lift(pointerId: number) {
    if (!press) return;
    const id = press.id;
    const cell = cellOf(id);
    press = null;
    pressing = null;
    if (!cell) return;
    const r = cell.getBoundingClientRect();
    grabOffset = { x: pointer.x - r.left, y: pointer.y - r.top };
    ghost = { x: r.left, y: r.top, w: r.width, h: r.height, dropping: false };
    liveOrder = app.tiles.map((tr) => tr.id);
    lastSwap = null;
    lifted = id;
    haptic(15);
    try {
      grid?.setPointerCapture(pointerId);
    } catch {
      /* the finger is already gone */
    }
    scrollFrame = requestAnimationFrame(autoScroll);
  }

  function tileMove(e: PointerEvent) {
    pointer = { x: e.clientX, y: e.clientY };
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLOP) cancelPress();
    if (!lifted || !ghost || ghost.dropping) return;
    ghost.x = e.clientX - grabOffset.x;
    ghost.y = e.clientY - grabOffset.y;
    retarget();
  }

  /** Moves the placeholder to the tile under the pointer. */
  function retarget() {
    if (!lifted) return;
    const over = slotAt(slots(), pointer.x, pointer.y);
    if (over !== lastSwap) lastSwap = null;
    if (!over || over === lifted || over === lastSwap) return;
    const next = moveTo(liveOrder, lifted, over);
    if (next === liveOrder) return;
    liveOrder = next;
    lastSwap = over;
    haptic(5);
  }

  /** Scrolls the page while the tile is held near the top or bottom edge. */
  function autoScroll() {
    if (!lifted || ghost?.dropping) return;
    const h = window.innerHeight;
    const dy = pointer.y < EDGE ? -(EDGE - pointer.y) : pointer.y > h - EDGE ? pointer.y - (h - EDGE) : 0;
    if (dy) {
      window.scrollBy(0, Math.round(dy / 4));
      retarget();
    }
    scrollFrame = requestAnimationFrame(autoScroll);
  }

  function cancelPress() {
    if (press) clearTimeout(press.timer);
    press = null;
    pressing = null;
  }

  async function tileUp() {
    cancelPress();
    if (!lifted || !ghost || ghost.dropping) return;
    cancelAnimationFrame(scrollFrame);
    swallowClick = true;
    setTimeout(() => (swallowClick = false), 400);
    const ids = $state.snapshot(liveOrder);
    // The floating tile glides into its new place, then the real one shows again.
    const slot = slots().find((s) => s.id === lifted);
    if (slot) Object.assign(ghost, { x: slot.left, y: slot.top, dropping: true });
    if (DROP_MS) await new Promise((r) => setTimeout(r, DROP_MS));
    settling = true;
    lifted = null;
    ghost = null;
    haptic(10);
    try {
      if (ids.some((id, i) => id !== app.tiles[i]?.id)) await db.write('reorderTiles', ids);
    } finally {
      settling = false;
    }
  }

  // While a tile is lifted, the finger no longer scrolls the page.
  $effect(() => {
    const el = grid;
    if (!el) return;
    const block = (e: TouchEvent) => {
      if (lifted) e.preventDefault();
    };
    el.addEventListener('touchmove', block, { passive: false });
    return () => el.removeEventListener('touchmove', block);
  });

  $effect(() => () => {
    cancelPress();
    cancelAnimationFrame(scrollFrame);
  });

  function drop() {
    if (!dragging) return;
    dragging = null;
    void save();
  }
</script>

<div class="page home">
  <header class="topbar">
    <h1 class="brand"><img src="./favicon.svg" alt="" width="28" height="28" /><span>{t('app.name')}</span></h1>
    <SyncBadge />
    {#if app.tiles.length > 1}
      <button
        class={['icon-btn', { on: reordering }]}
        onclick={reordering ? finishReorder : startReorder}
        aria-pressed={reordering}
        aria-label={t('dash.reorder')}
        title={t('dash.reorder')}
      >
        ↕️
      </button>
    {/if}
    {#if app.tiles.length > 0 && !reordering}
      <button
        class={['icon-btn', { on: searching }]}
        onclick={searching ? closeSearch : openSearch}
        aria-pressed={searching}
        aria-label={t('dash.search')}
        title={t('dash.search')}
      >
        🔍
      </button>
    {/if}
    {#if app.tiles.length && !reordering}
      <button
        class="icon-btn"
        onclick={() => go('overview')}
        aria-label={t('overview.title')}
        title={t('overview.title')}
      >
        📊
      </button>
    {/if}
    {#if mapped && !reordering}
      <button class="icon-btn" onclick={() => go('map')} aria-label={t('dash.map')} title={t('dash.map')}>🗺️</button>
    {/if}
    <button class="icon-btn" onclick={() => go('settings')} aria-label={t('dash.settings')} title={t('dash.settings')}>
      ⚙️
    </button>
  </header>

  {#if !app.persistent}
    <p class="banner warn">
      {memoryWarning(app.storageProblem, sync.mode === 'server' && !!sync.user)}
      {#if app.storageProblem?.issue === 'locked'}<button class="btn small retry" onclick={() => location.reload()}>
          {t('storage.retry')}
        </button>{/if}
    </p>
  {/if}

  {#if views.length === 0}
    <Welcome />
  {:else if reordering}
    <p class="small muted">{t('dash.reorder.help')}</p>
    <div class="lh org">
      <span class="lab"></span>
      <button class="link" onclick={() => pickAll(true)}>{t('dash.select.all')}</button>
      <button class="link" disabled={!picked.length} onclick={() => pickAll(false)}>{t('dash.select.none')}</button>
    </div>
    {#if chips.length > 1}
      <nav class="chips pickchips" {@attach sideScroll} aria-label={t('dash.select.by')}>
        {#each chips.filter((c) => c.view.kind !== 'all') as c (c.key)}
          <button class="chip" onclick={() => pickChip(c.view)}>
            {#if c.icon}<span aria-hidden="true">{c.icon}</span>
            {/if}{c.label} <small>{c.count}</small>
          </button>
        {/each}
      </nav>
    {/if}
    <div class="modebar">
      <select class="sort grow" bind:value={orgSort} aria-label={t('dash.sort')}>
        {#each SORT_MODES as m (m)}<option value={m}>{t(`dash.sort.${m}`)}</option>{/each}
      </select>
      {#if orgSort !== 'manual'}<button class="btn small" onclick={keepSorted}>{t('dash.sort.keep')}</button>{/if}
    </div>
    <ol class="reorder card" onpointermove={drag} onpointerup={drop} onpointercancel={drop}>
      {#each shownOrder as id, i (id)}
        {const tr = $derived(byId.get(id))}
        {#if tr}
          <li data-id={id} class={{ dragging: dragging === id }} style:--c={tr.color ?? 'var(--accent)'}>
            <label class="pick">
              <input
                type="checkbox"
                checked={picked.includes(id)}
                onchange={() => toggle(id)}
                aria-label={t('dash.select.row', { name: tr.name })}
              />
            </label>
            <span
              class={['handle', { off: orgSort !== 'manual' }]}
              role="button"
              tabindex="-1"
              aria-label={t('dash.reorder.drag', { name: tr.name })}
              onpointerdown={(e) => orgSort === 'manual' && grab(e, id)}
            >
              ⠿
            </span>
            <span class="icon" aria-hidden="true">{tr.icon ?? '•'}</span>
            <span class="grow name">{tr.name}</span>
            <button
              class="icon-btn"
              disabled={orgSort !== 'manual' || i === 0}
              onclick={() => move(id, -1)}
              aria-label={t('dash.reorder.up', { name: tr.name })}
            >
              ↑
            </button>
            <button
              class="icon-btn"
              disabled={orgSort !== 'manual' || i === order.length - 1}
              onclick={() => move(id, 1)}
              aria-label={t('dash.reorder.down', { name: tr.name })}
            >
              ↓
            </button>
          </li>
        {/if}
      {/each}
    </ol>
    <div class="row" style="margin-top:12px">
      <button class="btn primary" onclick={finishReorder}>{t('dash.reorder.done')}</button>
    </div>
  {:else}
    {#if searching}
      <div class="search" role="search">
        <span aria-hidden="true">🔍</span>
        <!-- svelte-ignore a11y_autofocus -->
        <input
          type="search"
          autofocus={!back}
          bind:value={() => homeSearch.query, (v) => Object.assign(homeSearch, { query: v, limit: 20 })}
          placeholder={t('dash.search.placeholder')}
          aria-label={t('dash.search')}
          onkeydown={(e) => {
            if (e.key === 'Escape') closeSearch();
          }}
        />
        <button class="link" onclick={closeSearch} aria-label={t('common.cancel')}>✕</button>
      </div>
      {#if answered && !found.length && !hits.events.length}<p class="muted center">{t('dash.search.none')}</p>{/if}
    {/if}
    {#if (groups.length || hasPinned) && !searchActive}
      <nav class="chips" {@attach sideScroll} aria-label={t('form.tags')}>
        {#each chips as c (c.key)}
          <button class={['chip', { on: c.on }]} aria-pressed={c.on} onclick={() => pickGroup(c.key)}>
            {#if c.icon}<span aria-hidden="true">{c.icon}</span>
            {/if}{c.label} <small>{c.count}</small>
          </button>
        {/each}
      </nav>
      <div class="modebar">
        <div class="seg" role="group" aria-label={t('dash.mode')}>
          <button aria-pressed={mode === 'tiles'} onclick={() => pickMode('tiles')}>▦ {t('dash.mode.tiles')}</button>
          <button aria-pressed={mode === 'list'} onclick={() => pickMode('list')}>☰ {t('dash.mode.list')}</button>
        </div>
        <select class="sort" value={sort} onchange={pickSort} aria-label={t('dash.sort')}>
          {#each SORT_MODES as m (m)}<option value={m}>{t(`dash.sort.${m}`)}</option>{/each}
        </select>
      </div>
    {/if}
    <!-- svelte-ignore a11y_no_static_element_interactions (the keyboard goes through ↕️ Réorganiser) -->
    <div
      class={['grid', { dragging: lifted }]}
      bind:this={grid}
      onpointerdown={tileDown}
      onpointermove={tileMove}
      onpointerup={tileUp}
      onpointercancel={tileUp}
      oncontextmenu={(e) => {
        if (press || lifted) e.preventDefault();
      }}
      onclickcapture={(e) => {
        if (swallowClick) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      {#each tileViews as v (v.tile.id)}
        <div
          class={[
            `cell ${tileSize(v.tile, v.display)}`,
            { placeholder: lifted === v.tile.id, pressing: pressing === v.tile.id },
          ]}
          data-cell={v.tile.id}
          style:--c={v.tile.color ?? 'var(--accent)'}
          animate:flip={{ duration: FLIP_MS, easing: cubicOut }}
        >
          <TileCard view={v} now={clock.now} onlog={(view, mode, event) => (logging = { view, mode, event })} />
        </div>
      {/each}
    </div>
    {#if rowViews.length}
      <section class="list" aria-label={t('dash.list')}>
        {#if searchActive}
          <div class="lh"><h2 class="lab">{t('dash.search.results')} <small>{rowViews.length}</small></h2></div>
        {/if}
        {#each rowViews as v (v.tile.id)}
          <CompactRow view={v} now={clock.now} onlog={(view, m, event) => (logging = { view, mode: m, event })} />
        {/each}
      </section>
    {/if}
    {#if searchActive && hits.events.length}
      <EventHitList
        events={hits.events}
        tiles={tileById}
        more={hits.more}
        onopen={openHit}
        onmore={() => (homeSearch.limit += 50)}
      />
    {/if}
    {#if ghost && liftedView}
      <div
        class={['ghost', { dropping: ghost.dropping }]}
        style:width="{ghost.w}px"
        style:height="{ghost.h}px"
        style:transform="translate3d({ghost.x}px, {ghost.y}px, 0)"
        style:--drop-ms="{DROP_MS}ms"
        aria-hidden="true"
      >
        <TileCard view={liftedView} now={clock.now} onlog={() => {}} lifted />
      </div>
    {/if}
    {#if views.length > 1 && !searchActive}<p class="small muted hint">{t('dash.dragHint')}</p>{/if}
  {/if}
  {#if !reordering && views.length}
    <div class="fabdock"><button class="fab btn primary" onclick={() => go('new')}>＋ {t('dash.new')}</button></div>
  {/if}
</div>

{#if reordering}
  {#if picked.length}
    <SelectionBar {picked} tags={definedTags([...app.tiles, ...app.archived], app.tagRows)} ondone={stopSelecting} />
  {/if}
{/if}

{#if logging}
  <EventDialog
    tile={logging.view.tile}
    fields={logging.view.fields}
    mode={logging.mode}
    event={logging.event ?? null}
    typical={logging.view.span?.avgMs ?? undefined}
    usualStart={logging.view.span?.avgStart ?? null}
    onclose={() => (logging = null)}
  />
{/if}

<style>
  /* 6 columns: small tile = 2, normal or tall = 3, wide = the whole row. 12 on a large screen. */
  /* position: relative makes the grid the offsetParent of its cells (see slots()). */
  .grid {
    position: relative;
    display: grid;
    gap: 12px;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    grid-auto-flow: row dense;
  }
  @media (min-width: 760px) {
    .grid {
      grid-template-columns: repeat(12, minmax(0, 1fr));
    }
  }
  .grid.dragging {
    touch-action: none;
  }
  .chips {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    margin: 0 -16px 12px;
    padding: 2px 16px;
    scrollbar-width: none;
  }
  .chip {
    flex: none;
    border: 1px solid var(--border);
    background: var(--surface);
    border-radius: 999px;
    padding: 7px 14px;
    font-weight: 700;
    cursor: pointer;
    white-space: nowrap;
  }
  .pickchips {
    margin-bottom: 8px;
  }
  .chip small {
    color: var(--muted);
    font-weight: 600;
    margin-left: 2px;
  }
  .chip.on {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-text);
  }
  .modebar {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    margin-bottom: 12px;
  }
  .modebar .seg {
    flex: 1;
    margin-bottom: 0;
  }
  .handle.off {
    opacity: 0.3;
  }
  .sort {
    flex: 0 1 45%;
    min-width: 0;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    border-radius: 999px;
    padding: 7px 10px;
    font-weight: 700;
    font-size: 0.85rem;
  }
  .seg {
    display: flex;
    background: var(--surface-2);
    border-radius: 999px;
    padding: 3px;
    margin-bottom: 12px;
  }
  .seg button {
    flex: 1;
    min-height: 44px;
    border: 0;
    background: none;
    border-radius: 999px;
    padding: 6px;
    font-weight: 700;
    cursor: pointer;
    color: var(--muted);
  }
  .seg button[aria-pressed='true'] {
    background: var(--surface);
    color: var(--text);
  }
  .list {
    background: var(--surface);
    border-radius: var(--radius-sm);
    margin: 12px 0;
    overflow: hidden;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 12px;
    padding: 4px 14px;
    border-radius: 999px;
    background: var(--surface);
    border: 2px solid var(--accent);
  }
  .search input::-webkit-search-cancel-button {
    display: none;
  }
  .search input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    padding: 8px 0;
    font-size: 1rem;
    outline: none;
  }
  .center {
    text-align: center;
  }
  .lh {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 14px 6px;
  }
  .lh .lab {
    flex: 1;
    padding: 0;
  }
  .link {
    border: 0;
    background: none;
    color: var(--accent);
    font-weight: 700;
    cursor: pointer;
    padding: 0;
  }
  .list .lab {
    display: flex;
    gap: 6px;
    align-items: baseline;
  }
  .list .lab {
    margin: 0;
    padding: 10px 14px 6px;
    font-size: 0.85rem;
    color: var(--muted);
    font-weight: 800;
  }
  .list :global(.row:first-of-type) {
    border-top: 0;
  }
  .chip.on small {
    color: inherit;
    opacity: 0.8;
  }
  /* Tile sizes: 6 columns (12 on a large screen). */
  .cell {
    grid-column: span 3;
    display: grid;
    min-width: 0;
  }
  .cell.small {
    grid-column: span 2;
  }
  .cell.wide {
    grid-column: 1 / -1;
  }
  .cell.tall {
    grid-row: span 2;
  }
  @media (min-width: 760px) {
    .cell.wide {
      grid-column: span 6;
    }
  }
  /* Long press in progress: the tile sinks a little, then lifts. */
  .cell > :global(.tile) {
    transition:
      transform 0.15s,
      opacity 0.15s;
  }
  .cell.pressing > :global(.tile) {
    transform: scale(0.96);
    transition: transform 0.4s ease-out;
  }
  /* The empty slot where the lifted tile will land. */
  .cell.placeholder {
    position: relative;
  }
  .cell.placeholder > :global(.tile) {
    opacity: 0;
  }
  .cell.placeholder::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: var(--radius);
    border: 2px dashed color-mix(in srgb, var(--c) 55%, transparent);
    background: color-mix(in srgb, var(--c) 10%, transparent);
  }
  /* The lifted tile, floating above the page under the finger. */
  .ghost {
    position: fixed;
    left: 0;
    top: 0;
    z-index: 50;
    display: grid;
    pointer-events: none;
    will-change: transform;
  }
  .ghost.dropping {
    transition: transform var(--drop-ms) cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  .ghost > :global(.tile) {
    animation: lift 0.18s ease-out both;
  }
  .ghost.dropping > :global(.tile) {
    animation: none;
    transform: none;
    box-shadow: none;
    transition:
      transform var(--drop-ms),
      box-shadow var(--drop-ms);
  }
  @keyframes lift {
    from {
      transform: none;
      box-shadow: none;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .cell.pressing > :global(.tile) {
      transform: none;
    }
    .ghost > :global(.tile) {
      animation: none;
    }
  }
  .hint {
    text-align: center;
    margin: 16px 0 0;
  }
  .org {
    padding: 0 4px 6px;
  }
  .link:disabled {
    opacity: 0.4;
    cursor: default;
  }
  /* The tap area of the box; the margins keep the row as tight as with the bare box. */
  .pick {
    display: grid;
    place-items: center;
    flex: none;
    width: 44px;
    height: 44px;
    margin: 0 -10px;
    cursor: pointer;
  }
  .reorder input[type='checkbox'] {
    width: 22px;
    height: 22px;
    accent-color: var(--accent);
    flex: none;
  }
  .reorder {
    list-style: none;
    margin: 0;
    padding: 4px 12px;
  }
  .reorder li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 0;
    border-bottom: 1px solid var(--border);
    border-left: 4px solid var(--c);
    padding-left: 8px;
    background: var(--surface);
    transition: opacity 0.1s;
  }
  .reorder li:last-child {
    border-bottom: 0;
  }
  .reorder li.dragging {
    opacity: 0.6;
  }
  .handle {
    cursor: grab;
    touch-action: none;
    user-select: none;
    font-size: 1.3rem;
    padding: 8px 6px;
    color: var(--muted);
  }
  .reorder .icon {
    font-size: 1.3rem;
  }
  .reorder .icon-btn:disabled {
    opacity: 0.25;
    cursor: default;
  }
  .reorder .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .icon-btn.on {
    background: var(--accent);
    color: var(--accent-text);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  /* Five buttons on a narrow phone: side by side, so that the name stays whole. */
  .topbar {
    gap: 0;
  }
  .topbar .icon-btn {
    padding: 0;
  }
  /* With the sync button too, the logo alone stands for the name (still read aloud). */
  @media (max-width: 459px) {
    .topbar:has(> .icon-btn:nth-of-type(6)) .brand span {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  }
  .brand img {
    border-radius: 8px;
  }
  /* Sticky, not fixed: on iOS (installed PWA) a fixed button was left mid-screen after a reload, because
     WebKit kept a stale layout viewport. Sticky is positioned against the scroll, which it cannot get wrong.
     The negative margin lets the dock overlap the page's bottom padding instead of adding height. */
  /* The page is at least one screen tall (dvh follows Safari's toolbar), so with few tiles the dock's
     in-flow position, pushed down by margin-top: auto, is the bottom of the screen, not right under the content. */
  .home {
    display: flex;
    flex-direction: column;
    min-height: 100vh;
    min-height: 100dvh;
    box-sizing: border-box;
  }
  .home > .fabdock {
    margin-top: auto;
  }
  .fabdock {
    position: sticky;
    bottom: calc(16px + env(safe-area-inset-bottom));
    z-index: 15;
    display: flex;
    justify-content: flex-end;
    margin-bottom: -56px;
    pointer-events: none;
  }
  .fab {
    pointer-events: auto;
    border-radius: 999px;
    box-shadow: 0 6px 20px color-mix(in srgb, var(--accent) 40%, transparent);
    min-height: 56px;
    padding: 0 22px;
    font-family: var(--font-display);
    font-size: 1.05rem;
  }
</style>

<script lang="ts">
  import { chipPref } from '../../lib/chip-pref.svelte';
  import Welcome from '../components/Welcome.svelte';
  import { memoryWarning } from '../../lib/storage';
  import { sync } from '../../lib/sync/sync.svelte';
  import { mergeLinks, unmergeLinks } from '../../lib/sync/client';
  import { app, clock, toast, tileView, type TileView } from '../../lib/state.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { go } from '../../lib/router.svelte';
  import { db } from '../../lib/db/client';
  import TagDialog from '../components/TagDialog.svelte';
  import ExportDialog from '../components/ExportDialog.svelte';
  import { exportAs, type ExportKind } from '../../lib/io/export';
  import MergeDialog from '../components/MergeDialog.svelte';
  import type { FieldTarget, MergeResult } from '../../lib/domain/merge';
  import CompactRow from '../components/CompactRow.svelte';
  import TileCard from '../components/TileCard.svelte';
  import EventDialog from '../components/EventDialog.svelte';
  import SyncBadge from '../components/SyncBadge.svelte';
  import { flip } from 'svelte/animate';
  import { cubicOut } from 'svelte/easing';
  import { originLabels } from '../../lib/origin';
  import { lookOf } from '../../lib/sources.svelte';
  import type { ForgeKind } from '../../lib/forges';
  import { tagIcon } from '../../lib/domain/source-tags';
  import { tagsOf } from '../../lib/domain/tags';
  import {
    defaultViewMode,
    EVERYTHING,
    FAVORITES,
    UNTAGGED,
    tagNames,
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
  const groups = $derived(tagNames(app.tiles));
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
  let grouping = $state(false);
  /** A batch is running: the bar shows it and ignores further taps (30 tiles with their entries take a moment). */
  let busy = $state(false);
  async function working(fn: () => Promise<void>) {
    if (busy) return;
    busy = true;
    // Let the « working » state paint before the (synchronous) database work starts.
    await new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    try {
      await fn();
    } finally {
      busy = false;
    }
  }
  /** How many selected tiles carry each tag (for the three-state boxes). */
  const pickedCounts = $derived.by(() => {
    const counts: Record<string, number> = {};
    for (const tr of app.tiles)
      if (picked.includes(tr.id)) for (const tag of tagsOf(tr)) counts[tag] = (counts[tag] ?? 0) + 1;
    return counts;
  });
  async function applyTags(change: { add: string[]; remove: string[] }) {
    const ids = $state.snapshot(picked);
    grouping = false;
    if (!change.add.length && !change.remove.length) return;
    await working(async () => {
      const before = await db.write('setTags', ids, change);
      stopSelecting();
      if (!before.length) return;
      toast(t('dash.tag.done', { n: before.length }), {
        icon: '🏷️',
        action: { label: t('common.undo'), run: () => void db.write('restoreTags', before) },
      });
    });
  }
  /** Every selected tile is pinned already: the button then unpins. */
  const allPinned = $derived(
    picked.length > 0 && picked.every((id) => app.tiles.find((tr) => tr.id === id)?.pinned === 1),
  );
  const pinPicked = () =>
    working(async () => {
      const pin = !allPinned;
      const changed = await db.write('setPinned', $state.snapshot(picked), pin);
      stopSelecting();
      if (!changed.length) return;
      toast(t(pin ? 'dash.pin.done' : 'dash.unpin.done', { n: changed.length }), {
        icon: '📌',
        action: { label: t('common.undo'), run: () => void db.write('setPinned', changed, !pin) },
      });
    });
  const archivePicked = () =>
    working(async () => {
      const ids = $state.snapshot(picked);
      if (!ids.length) return;
      await db.write('setArchivedMany', ids, true);
      stopSelecting();
      toast(t('dash.archive.done', { n: ids.length }), {
        icon: '📦',
        action: { label: t('common.undo'), run: () => void db.write('setArchivedMany', ids, false) },
      });
    });
  let exporting = $state(false);
  async function exportPicked(kind: ExportKind) {
    exporting = false;
    await working(async () => {
      try {
        await exportAs(kind, $state.snapshot(picked));
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e));
      }
    });
  }
  let merging = $state(false);
  async function mergePicked(target: string, sources: { id: string; fields: Record<string, FieldTarget> }[]) {
    merging = false;
    await working(async () => {
      const r: MergeResult = await db.write('mergeTiles', target, sources);
      stopSelecting();
      const carried = carryLinks(target, r.undo.sources);
      toast(t('merge.done', { n: r.moved }), {
        icon: '🔀',
        action: {
          label: t('common.undo'),
          run: () =>
            void (async () => {
              // The sources go back where they were, then the tiles come back.
              const l = await carried;
              if (l) await unmergeLinks(target, l.moves).catch(() => toast(t('merge.linksFailed'), { icon: '⚠️' }));
              await db.write('undoMerge', r.undo);
            })(),
        },
      });
      await carried;
    });
  }
  /** The accounts and calendars that fed the merged tiles feed the kept one (server only). */
  async function carryLinks(target: string, sources: string[]) {
    try {
      const l = await mergeLinks(target, sources);
      if (l && l.skipped) toast(t('merge.linksKept', { n: l.skipped }), { icon: '🔗' });
      return l;
    } catch {
      toast(t('merge.linksFailed'), { icon: '⚠️' });
      return null;
    }
  }
  async function trashPicked() {
    const ids = $state.snapshot(picked);
    if (busy || !ids.length || !confirm(t('dash.select.confirm', { n: ids.length }))) return;
    await working(async () => {
      await db.write('deleteTiles', ids);
      stopSelecting();
      toast(t('dash.select.done', { n: ids.length }), {
        icon: '🗑️',
        action: { label: t('common.undo'), run: () => void db.write('restoreTiles', ids) },
      });
    });
  }
  // ---------- search: filters live over every group (all local, so it works offline) ----------
  let searching = $state(false);
  let query = $state('');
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
          views.map((v) => [
            v.tile.id,
            originLabels(samples.get(v.tile.id) ?? [], (k: ForgeKind) => t(`forge.kind.${k}`), lookOf).join(' '),
          ]),
        )
      : new Map<string, string>(),
  );
  const found = $derived(
    searchActive
      ? views.filter((v) => searchTiles([v.tile], query, () => originText.get(v.tile.id) ?? '').length > 0)
      : [],
  );
  function openSearch() {
    searching = true;
  }
  function closeSearch() {
    searching = false;
    query = '';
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
    <h1 class="brand"><img src="./favicon.svg" alt="" width="28" height="28" />{t('app.name')}</h1>
    <SyncBadge />
    {#if app.tiles.length > 1}
      <button
        class="icon-btn"
        class:on={reordering}
        onclick={reordering ? finishReorder : startReorder}
        aria-pressed={reordering}
        aria-label={t('dash.reorder')}
        title={t('dash.reorder')}
      >
        ↕️
      </button>
    {/if}
    {#if app.tiles.length > 1 && !reordering}
      <button
        class="icon-btn"
        class:on={searching}
        onclick={searching ? closeSearch : openSearch}
        aria-pressed={searching}
        aria-label={t('dash.search')}
        title={t('dash.search')}
      >
        🔍
      </button>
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
      <nav class="chips pickchips" aria-label={t('dash.select.by')}>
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
        {@const tr = byId.get(id)}
        {#if tr}
          <li data-id={id} class:dragging={dragging === id} style:--c={tr.color ?? 'var(--accent)'}>
            <input
              type="checkbox"
              checked={picked.includes(id)}
              onchange={() => toggle(id)}
              aria-label={t('dash.select.row', { name: tr.name })}
            />
            <span
              class="handle"
              class:off={orgSort !== 'manual'}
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
          autofocus
          bind:value={query}
          placeholder={t('dash.search.placeholder')}
          aria-label={t('dash.search')}
          onkeydown={(e) => {
            if (e.key === 'Escape') closeSearch();
          }}
        />
        <button class="link" onclick={closeSearch} aria-label={t('common.cancel')}>✕</button>
      </div>
      {#if searchActive && !found.length}<p class="muted center">{t('dash.search.none')}</p>{/if}
    {/if}
    {#if (groups.length || hasPinned) && !searchActive}
      <nav class="chips" aria-label={t('form.tags')}>
        {#each chips as c (c.key)}
          <button class="chip" class:on={c.on} aria-pressed={c.on} onclick={() => pickGroup(c.key)}>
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
      class="grid"
      class:dragging={lifted}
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
          class="cell {tileSize(v.tile, v.display)}"
          class:placeholder={lifted === v.tile.id}
          class:pressing={pressing === v.tile.id}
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
    {#if ghost && liftedView}
      <div
        class="ghost"
        class:dropping={ghost.dropping}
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
    <div class="actionbar" role="toolbar" aria-label={t('dash.reorder')} aria-busy={busy}>
      <span class="count" role="status">
        {busy ? `⏳ ${t('dash.busy', { n: picked.length })}` : t('dash.select.count', { n: picked.length })}
      </span>
      {#if busy}<div class="bar" aria-hidden="true"><i></i></div>{/if}
      <button class="btn" disabled={busy} onclick={() => (grouping = true)}>🏷️ {t('dash.tag.button')}</button>
      <button class="btn" disabled={busy} onclick={pinPicked}>
        📌 {allPinned ? t('dash.unpin.button') : t('dash.pin.button')}
      </button>
      <button class="btn" disabled={busy || picked.length < 2} onclick={() => (merging = true)}>
        🔀 {t('merge.button')}
      </button>
      <button class="btn" disabled={busy} onclick={() => (exporting = true)}>📤 {t('dash.export.button')}</button>
      <button class="btn" disabled={busy} onclick={archivePicked}>📦 {t('dash.archive.button')}</button>
      <button class="btn danger" disabled={busy} onclick={trashPicked}>🗑️ {t('dash.select.trash')}</button>
    </div>
  {/if}
{/if}

{#if exporting}
  <ExportDialog total={picked.length} onpick={exportPicked} onclose={() => (exporting = false)} />
{/if}

{#if merging}
  <MergeDialog ids={$state.snapshot(picked)} onmerge={mergePicked} onclose={() => (merging = false)} />
{/if}

{#if grouping}
  <TagDialog
    tags={groups}
    counts={pickedCounts}
    total={picked.length}
    onapply={applyTags}
    onclose={() => (grouping = false)}
  />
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
  .actionbar .count {
    grid-column: 1 / -1;
    text-align: center;
    font-size: 0.85rem;
    color: var(--muted);
  }
  .actionbar {
    position: fixed;
    left: 12px;
    right: 12px;
    bottom: calc(12px + env(safe-area-inset-bottom));
    z-index: 20;
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 6px 8px;
    padding: 10px 12px;
    border-radius: 22px;
    background: var(--surface);
    box-shadow: 0 6px 24px rgb(20 10 60 / 0.25);
    font-weight: 700;
  }
  .actionbar .btn {
    border-radius: 999px;
    min-height: 42px;
    padding: 0 6px;
    font-size: 0.82rem;
    display: grid;
    grid-auto-flow: row;
    place-items: center;
    line-height: 1.15;
    font-weight: 800;
    cursor: pointer;
  }
  .actionbar .btn:disabled {
    opacity: 0.4;
  }
  /* Same look as the other actions: only the label is red, so it does not read as « selected ». */
  .actionbar .danger {
    color: var(--bad);
  }
  .actionbar .bar {
    grid-column: 1 / -1;
    height: 4px;
    border-radius: 2px;
    background: var(--surface-2);
    overflow: hidden;
  }
  .actionbar .bar i {
    display: block;
    height: 100%;
    width: 40%;
    border-radius: 2px;
    background: var(--accent);
    animation: slide 1s ease-in-out infinite alternate;
  }
  @keyframes slide {
    from {
      margin-left: 0;
    }
    to {
      margin-left: 60%;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .actionbar .bar i {
      animation: none;
      width: 100%;
    }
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

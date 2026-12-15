<script lang="ts">
  import { confirmAction } from '../../lib/confirm.svelte';
  /**
   * The bar of the home screen's « Organiser » mode: what can be done to the ticked tiles at once
   * (tags, pin, merge, export, archive, trash), each with its undo.
   */
  import { mergeLinks, unmergeLinks } from '../../lib/sync/client';
  import { app, toast } from '../../lib/state.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { db } from '../../lib/db/client';
  import TagDialog from './TagDialog.svelte';
  import ExportDialog from './ExportDialog.svelte';
  import { exportAs, type ExportKind } from '../../lib/io/export';
  import MergeDialog from './MergeDialog.svelte';
  import type { FieldTarget, MergeResult } from '../../lib/domain/merge';
  import { tagsOf } from '../../lib/domain/tags';

  let {
    picked,
    tags,
    ondone,
  }: {
    /** The ticked tiles. */
    picked: string[];
    /** Every tag, for the tag dialog. */
    tags: string[];
    /** An action went through: the selection ends. */
    ondone: () => void;
  } = $props();
  const stopSelecting = () => ondone();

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
    if (busy || !ids.length || !(await confirmAction(t('dash.select.confirm', { n: ids.length }), t('common.delete'))))
      return;
    await working(async () => {
      await db.write('deleteTiles', ids);
      stopSelecting();
      toast(t('dash.select.done', { n: ids.length }), {
        icon: '🗑️',
        action: { label: t('common.undo'), run: () => void db.write('restoreTiles', ids) },
      });
    });
  }
</script>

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

{#if exporting}
  <ExportDialog total={picked.length} onpick={exportPicked} onclose={() => (exporting = false)} />
{/if}

{#if merging}
  <MergeDialog ids={$state.snapshot(picked)} onmerge={mergePicked} onclose={() => (merging = false)} />
{/if}

{#if grouping}
  <TagDialog
    {tags}
    counts={pickedCounts}
    total={picked.length}
    onapply={applyTags}
    onclose={() => (grouping = false)}
  />
{/if}

<style>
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
</style>

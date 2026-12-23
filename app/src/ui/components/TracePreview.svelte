<script lang="ts">
  import { untrack } from 'svelte';
  import { fileBytes } from '../../lib/attach';
  import type { Attachment } from '../../lib/db/attachments';
  import { db } from '../../lib/db/client';
  import { fmtNumber, humanDuration, t } from '../../lib/i18n/index.svelte';
  import { drawing, type Drawing } from '../../lib/io/track';
  import { app } from '../../lib/state.svelte';
  import TraceViewer from './TraceViewer.svelte';
  import TrackMap from './TrackMap.svelte';

  /** The route at the top of its entry: one tap opens it full screen. */
  let { eventId }: { eventId: string } = $props();

  let file = $state.raw<Attachment | null>(null);
  let route = $state.raw<Drawing | null>(null);
  let open = $state(false);

  // A file added or removed in the entry below changes what is shown.
  $effect(() => {
    void app.rev;
    const id = eventId;
    void db.call('attachmentTraces', [id]).then(async (found) => {
      const first = found[id];
      if (!first) {
        file = route = null;
        open = false;
        return;
      }
      if (first.id === untrack(() => file?.id)) return;
      const bytes = await fileBytes(first);
      const d = bytes ? drawing(bytes) : null;
      const drawn = d && typeof d !== 'string' ? d : null;
      file = drawn ? first : null;
      route = drawn;
    });
  });

  const figures = (d: Drawing) =>
    [
      `${fmtNumber(d.stats.distance / 1000, 2)} ${t('track.km')}`,
      d.stats.duration != null ? humanDuration(0, d.stats.duration) : null,
    ]
      .filter(Boolean)
      .join(' · ');
</script>

{#if file && route}
  <button type="button" class="preview" onclick={() => (open = true)} aria-label="{t('track.view')} {file.name}">
    <!-- Drawn again once the viewer closes: the background may have been turned on or off there. -->
    <span class="drawn">
      {#key open}<TrackMap points={route.points} colours={route.colours} still />{/key}
    </span>
    <span class="caption"><b>{figures(route)}</b><span>{t('track.enlarge')} ⤢</span></span>
  </button>
  {#if open}<TraceViewer {file} onclose={() => (open = false)} />{/if}
{/if}

<style>
  .preview {
    display: block;
    width: 100%;
    margin: 0 0 12px;
    padding: 0;
    overflow: hidden;
    border: 1px solid var(--surface-2);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .drawn {
    display: block;
    height: 180px;
    pointer-events: none;
  }
  .caption {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    background: var(--surface);
  }
</style>

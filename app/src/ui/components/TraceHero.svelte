<script lang="ts">
  import type { Attachment } from '../../lib/db/attachments';
  import { t } from '../../lib/i18n/index.svelte';
  import { elevationPath, type Drawing } from '../../lib/io/track';
  import { routeOf } from '../../lib/routes';
  import TraceViewer from './TraceViewer.svelte';
  import TrackMap from './TrackMap.svelte';

  /** The route across the top of the reading page: a tap opens the full-screen viewer. */
  let { file, profile = $bindable('') }: { file: Attachment; profile?: string } = $props();

  let route = $state.raw<Drawing | null>(null);
  let failed = $state<'gone' | 'empty' | 'unsupported' | null>(null);
  let open = $state(false);

  $effect(() => {
    const mine = file.id;
    void routeOf(file)
      .catch(() => 'gone' as const)
      .then((d) => {
        if (mine !== file.id) return;
        failed = typeof d === 'string' ? d : null;
        route = typeof d === 'string' ? null : d;
        profile = route ? elevationPath(route, 350, 56) : '';
      });
  });
</script>

<button type="button" class="map" onclick={() => (open = true)} aria-label="{t('track.view')} {file.name}">
  {#if route}
    <!-- Drawn again for another route, and once the viewer closes (the background may have changed there). -->
    {#key [route, open]}<TrackMap points={route.points} colours={route.colours} still />{/key}
  {:else if failed}
    <span class="muted">{t(failed === 'gone' ? 'attach.err.gone' : `track.${failed}`)}</span>
  {/if}
</button>
{#if open}<TraceViewer {file} onclose={() => (open = false)} />{/if}

<style>
  .map {
    display: grid;
    width: 100%;
    height: min(330px, 45vh);
    padding: 0;
    border: 0;
    border-radius: var(--radius);
    overflow: hidden;
    background: var(--surface-2);
    cursor: pointer;
  }
  .map > :global(*) {
    pointer-events: none;
  }
  .muted {
    place-self: center;
  }
</style>

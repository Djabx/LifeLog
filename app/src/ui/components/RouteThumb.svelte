<script lang="ts">
  import type { Attachment } from '../../lib/db/attachments';
  import { MINI, miniOf } from '../../lib/routes';

  /** The shape of a route in the journal, read once it comes on screen. No map: nothing is asked of OpenStreetMap. */
  let { file }: { file: Attachment } = $props();

  let box: HTMLSpanElement;
  let paths = $state.raw<[string, string][] | null>([]);
  let seen = $state(false);

  $effect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      seen = true;
      return;
    }
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) seen = true;
      },
      { rootMargin: '200px' },
    );
    io.observe(box);
    return () => io.disconnect();
  });
  $effect(() => {
    if (!seen) return;
    const mine = file.sha256;
    void miniOf(file).then(
      (p) => mine === file.sha256 && (paths = p),
      () => (paths = null),
    );
  });
</script>

<span class="thumb" bind:this={box}>
  {#if paths}
    <svg viewBox="0 0 {MINI} {MINI}" aria-hidden="true">
      {#each paths as [colour, d] (colour)}
        <path {d} fill="none" stroke={colour} stroke-width="3.5" stroke-linecap="round" />
      {/each}
    </svg>
  {:else}
    <span class="none" aria-hidden="true">📍</span>
  {/if}
</span>

<style>
  .thumb {
    flex: none;
    width: 76px;
    height: 76px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    overflow: hidden;
  }
  .none {
    display: grid;
    place-items: center;
    height: 100%;
    font-size: 1.4rem;
  }
  svg {
    display: block;
    width: 100%;
    height: 100%;
  }
</style>

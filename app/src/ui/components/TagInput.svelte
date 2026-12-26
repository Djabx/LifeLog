<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import { go } from '../../lib/router.svelte';

  /**
   * The tags of one tile, picked among the tags that exist (they are made, renamed and deleted in
   * Settings > Tags): one toggle chip per tag. A tag the tile already carries stays listed.
   */
  let { value = $bindable(), options }: { value: string[]; options: string[] } = $props();
  const has = (tag: string) => value.some((v) => v.toLowerCase() === tag.toLowerCase());
  /** The tags that exist, and the ones this tile carries that are not among them (kept, never lost silently). */
  const shown = $derived([
    ...options,
    ...value.filter((v) => !options.some((o) => o.toLowerCase() === v.toLowerCase())),
  ]);
  function toggle(tag: string) {
    value = has(tag) ? value.filter((v) => v.toLowerCase() !== tag.toLowerCase()) : [...value, tag];
  }
</script>

<div class="taginput">
  {#if shown.length}
    <div class="chips" role="group" aria-label={t('form.tags')}>
      {#each shown as tag (tag)}
        <button type="button" class={['chip', { on: has(tag) }]} aria-pressed={has(tag)} onclick={() => toggle(tag)}>
          {tag}
        </button>
      {/each}
    </div>
  {/if}
  <button type="button" class="btn small" onclick={() => go('settings?fold=tags')}>
    🏷️ {t('form.tagsManage')}
  </button>
</div>

<style>
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 8px;
  }
  .chip {
    border: 1px solid var(--border, currentColor);
    border-radius: 999px;
    padding: 5px 12px;
    font: inherit;
    font-weight: 700;
    background: var(--surface);
    color: inherit;
    cursor: pointer;
  }
  .chip.on {
    background: var(--primary, #5b3df5);
    border-color: var(--primary, #5b3df5);
    color: #fff;
  }
</style>

<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';

  let { groups, count, onpick, onclose }: { groups: string[]; count: number; onpick: (group: string | null) => void; onclose: () => void } = $props();
  let dialog = $state<HTMLDialogElement>();
  let fresh = $state('');

  $effect(() => {
    dialog?.showModal();
  });

  function pick(g: string | null) {
    onpick(g);
    dialog?.close();
  }
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="group-title">
  <div class="dialog-body">
    <h2 id="group-title" style="margin-top:0">📁 {t('dash.group.title', { n: count })}</h2>
    {#if groups.length}
      <div class="chips" role="group" aria-label={t('dash.group.existing')}>
        {#each groups as g (g)}<button type="button" class="chip" onclick={() => pick(g)}>{g}</button>{/each}
      </div>
    {/if}
    <form class="new" onsubmit={(e) => { e.preventDefault(); if (fresh.trim()) pick(fresh.trim()); }}>
      <label class="field">
        <span>{t('dash.group.new')}</span>
        <input type="text" bind:value={fresh} maxlength="40" placeholder={t('form.groupPlaceholder')} />
      </label>
      <div class="row">
        <button type="submit" class="btn primary" disabled={!fresh.trim()}>{t('dash.group.assign')}</button>
        <button type="button" class="btn" onclick={() => pick(null)}>{t('dash.group.remove')}</button>
        <button type="button" class="btn" onclick={() => dialog?.close()}>{t('common.cancel')}</button>
      </div>
    </form>
  </div>
</dialog>

<style>
  .chips { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
  .chip { border: 1px solid var(--border); background: var(--surface); border-radius: 999px; padding: 8px 14px; font-weight: 700; cursor: pointer; }
  .new .row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
</style>

<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import type { ExportKind } from '../../lib/io/export';

  /** Format choice for exporting the selected trackers only. */
  let { total, onpick, onclose }: { total: number; onpick: (kind: ExportKind) => void; onclose: () => void } = $props();
  let dialog = $state<HTMLDialogElement>();
  $effect(() => {
    dialog?.showModal();
  });
  function pick(kind: ExportKind) {
    onpick(kind);
    dialog?.close();
  }
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="export-title">
  <div class="dialog-body">
    <h2 id="export-title" style="margin-top:0">📤 {t('dash.export.title', { n: total })}</h2>
    <div class="col">
      <button type="button" class="btn" onclick={() => pick('zip')}>{t('settings.export.zip')}</button>
      <button type="button" class="btn" onclick={() => pick('sqlite')}>{t('settings.export.sqlite')}</button>
      <button type="button" class="btn" onclick={() => pick('json')}>{t('settings.export.json')}</button>
      <button type="button" class="btn" onclick={() => pick('csv')}>{t('settings.export.csv')}</button>
    </div>
    <p class="small muted">{t('dash.export.note')}</p>
    <div class="row actions">
      <button type="button" class="btn" onclick={() => dialog?.close()}>{t('common.cancel')}</button>
    </div>
  </div>
</dialog>

<style>
  .col {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: 8px;
  }
</style>

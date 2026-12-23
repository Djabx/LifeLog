<script lang="ts">
  import { fileBytes } from '../../lib/attach';
  import type { Attachment } from '../../lib/db/attachments';
  import { t } from '../../lib/i18n/index.svelte';
  import TrackView from './TrackView.svelte';

  /** A route file full screen, on top of whatever opened it. */
  let { file, onclose }: { file: Attachment; onclose: () => void } = $props();

  let dialog: HTMLDialogElement;
  let bytes = $state.raw<Uint8Array | null | undefined>(undefined);

  $effect(() => {
    dialog.showModal?.();
    void fileBytes(file).then((b) => (bytes = b));
  });

  /** Closing through the dialog gives the focus back to what opened it. */
  const close = () => (dialog.close ? dialog.close() : onclose());
</script>

<dialog
  bind:this={dialog}
  class="viewer"
  aria-label={file.name}
  onclose={(e) => {
    e.stopPropagation();
    onclose();
  }}
>
  <header>
    <strong class="grow">{file.name}</strong>
    <button type="button" class="btn small" onclick={close} aria-label={t('common.close')}>✕</button>
  </header>
  <div class="body">
    {#if bytes}<TrackView {bytes} />{:else if bytes === null}<p class="muted">{t('attach.err.gone')}</p>{/if}
  </div>
</dialog>

<style>
  .viewer {
    width: min(720px, 100vw);
    max-width: 100vw;
    height: 100dvh;
    max-height: 100dvh;
    overflow: hidden;
  }
  .viewer[open] {
    display: flex;
    flex-direction: column;
  }
  header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: calc(8px + env(safe-area-inset-top)) 12px 8px 16px;
    overflow-wrap: anywhere;
  }
  .body {
    flex: 1;
    min-height: 0;
  }
</style>

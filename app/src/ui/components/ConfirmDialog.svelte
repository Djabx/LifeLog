<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import { answer, confirmState } from '../../lib/confirm.svelte';

  /** The in-app replacement of `confirm()`: one modal question, one button per choice, always a Cancel. */
  let dialog = $state<HTMLDialogElement>();
  const q = $derived(confirmState.current);

  /** Closing cancels only the question this dialog showed, not a newer one asked since. */
  function cancel(shown: typeof q) {
    if (shown && confirmState.current === shown) answer(null);
  }

  $effect(() => {
    confirmState.hosted = true;
    return () => {
      answer(null);
      confirmState.hosted = false;
    };
  });
  $effect(() => {
    if (q && dialog && !dialog.open) dialog.showModal();
  });
</script>

{#if q}
  <dialog bind:this={dialog} aria-labelledby="confirm-msg" oncancel={() => cancel(q)} onclose={() => cancel(q)}>
    <div class="dialog-body">
      <p id="confirm-msg" class="msg">{q.message}</p>
      <div class="actions">
        {#each q.choices as c, i (i)}
          <button
            type="button"
            class="btn"
            class:primary={!c.danger}
            class:danger={c.danger}
            onclick={() => {
              answer(c.value);
              dialog?.close();
            }}
          >
            {c.label}
          </button>
        {/each}
        <!-- svelte-ignore a11y_autofocus -->
        <button type="button" class="btn" autofocus onclick={() => dialog?.close()}>{t('common.cancel')}</button>
      </div>
    </div>
  </dialog>
{/if}

<style>
  .msg {
    margin: 0 0 16px;
    white-space: pre-line;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    justify-content: flex-end;
  }
  .btn {
    min-height: 44px;
  }
</style>

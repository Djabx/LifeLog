<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import type { Key } from '../../lib/i18n/fr';
  import type { Form } from '../../lib/connectors/manifest';
  import { formDefaults } from '../../lib/connectors/manifest';
  import { submitBody } from '../../lib/connectors/form-hooks';
  import { api } from '../../lib/sync/client';
  import ConnectorForm from './ConnectorForm.svelte';

  /**
   * Adds an account to a connector with one request, from the `form` of its manifest (fields,
   * rules and `submit`): the server checks the account (and says why not), keeps its secrets
   * encrypted, and answers with what `oncreated` needs.
   */
  let { form, oncreated, oncancel }: { form: Form; oncreated: (response: never) => void; oncancel?: () => void } =
    $props();

  // svelte-ignore state_referenced_locally
  let values = $state<Record<string, string | boolean>>(formDefaults(form));
  let valid = $state(false);
  let busy = $state(false);
  let error = $state('');

  async function add() {
    if (!form.submit) return;
    busy = true;
    error = '';
    try {
      const r = await api<never>(form.submit.path, { method: 'POST', json: submitBody(form, values) });
      for (const k of form.submit.clear ?? []) values[k] = '';
      oncreated(r);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }
</script>

<div class="account-form">
  <!-- Typing or picking something else clears the last error. -->
  <div role="presentation" oninput={() => (error = '')} onclick={() => (error = '')}>
    <ConnectorForm {form} bind:values bind:valid />
  </div>
  {#if busy && form.submit}<p class="small muted" role="status">⏳ {t(form.submit.busy as Key)}</p>{/if}
  {#if error}<p class="banner warn small" role="alert">{error}</p>{/if}
  <div class="row end">
    {#if oncancel}<button type="button" class="btn" onclick={oncancel}>{t('common.cancel')}</button>{/if}
    <button type="button" class="btn primary" disabled={busy || !valid} onclick={add}>{t('accounts.add')}</button>
  </div>
</div>

<style>
  .account-form {
    display: grid;
    gap: 12px;
    --connector-gap: 12px;
  }
  .account-form :global(.connector-form p) {
    margin: 0;
  }
  .account-form :global(.connector-form .field) {
    margin-bottom: 0;
  }
  .banner {
    margin: 0;
  }
  p {
    margin: 0;
  }
  .end {
    justify-content: flex-end;
  }
</style>

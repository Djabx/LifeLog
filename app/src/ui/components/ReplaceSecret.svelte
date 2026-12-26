<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import type { Key } from '../../lib/i18n/fr';
  import { secretForm, type Manifest } from '../../lib/connectors/manifest';
  import { submitBody } from '../../lib/connectors/form-hooks';
  import { toast } from '../../lib/state.svelte';
  import { api } from '../../lib/sync/client';
  import ConnectorForm from './ConnectorForm.svelte';

  /**
   * Replaces what an account signs in with (an expired key, a changed password): the secret fields of
   * its form, sent to the server, which checks them and keeps the account's links.
   */
  let {
    m,
    account,
    onreplaced,
  }: {
    m: Manifest;
    account: { id: string; name: string; settings?: Record<string, unknown>; stored?: string[] };
    onreplaced: () => void;
  } = $props();

  const form = $derived(secretForm(m, account.settings ?? {}, account.stored ?? []));
  const what = $derived(form?.fields.find((f) => f.type === 'secret')?.label as Key | undefined);
  let open = $state(false);
  let values = $state<Record<string, string | boolean>>({});
  let valid = $state(false);
  let busy = $state(false);
  let error = $state('');
  const typed = $derived(!!form?.fields.some((f) => f.type === 'secret' && String(values[f.key] ?? '').trim() !== ''));

  function start() {
    error = '';
    // The plain settings choose the wording of the fields (which forge, which calendar service).
    values = Object.fromEntries(
      Object.entries(account.settings ?? {}).filter(([, v]) => typeof v === 'string'),
    ) as Record<string, string>;
    open = true;
  }
  function close() {
    values = {};
    open = false;
  }

  async function replace() {
    if (!form) return;
    busy = true;
    error = '';
    try {
      await api(`/api/v1/connectors/${m.id}/accounts/${account.id}`, {
        method: 'PATCH',
        json: submitBody(form, values),
      });
      close();
      toast(t('accounts.replaced', { name: account.name }), { icon: m.icon });
      onreplaced();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }
</script>

{#if form && what}
  {#if open}
    <div class="replace">
      <div role="presentation" oninput={() => (error = '')}>
        <ConnectorForm {form} bind:values bind:valid />
      </div>
      {#if busy && m.form?.submit}<p class="small muted" role="status">⏳ {t(m.form.submit.busy as Key)}</p>{/if}
      {#if error}<p class="banner warn small" role="alert">{error}</p>{/if}
      <div class="row end">
        <button type="button" class="btn" onclick={close}>{t('common.cancel')}</button>
        <button type="button" class="btn primary" disabled={busy || !valid || !typed} onclick={replace}>
          {t('accounts.replaceSave')}
        </button>
      </div>
    </div>
  {:else}
    <button class="btn small" onclick={start}>🔑 {t('accounts.replace', { what: t(what) })}</button>
  {/if}
{/if}

<style>
  .replace {
    display: grid;
    gap: 12px;
    --connector-gap: 12px;
  }
  .replace p {
    margin: 0;
  }
  .end {
    justify-content: flex-end;
  }
</style>

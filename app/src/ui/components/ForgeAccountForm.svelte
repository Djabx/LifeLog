<script lang="ts">
  import { kindLabel } from '../../lib/account-names';
  import { t } from '../../lib/i18n/index.svelte';
  import { api } from '../../lib/sync/client';
  import {
    defaultInstance,
    FORGE_ICONS,
    FORGE_KINDS,
    host,
    normalizeInstance,
    tokenPage,
    type ForgeAccount,
    type ForgeKind,
  } from '../../lib/forges';

  /**
   * Adds a forge account (GitHub, GitLab, Forgejo/Gitea) with a read-only token. The server
   * checks the token, keeps it encrypted, and the account can then feed any tracker.
   */
  let { oncreated, oncancel }: { oncreated: (account: ForgeAccount, repos: number) => void; oncancel?: () => void } =
    $props();

  let kind = $state<ForgeKind>('github');
  let instance = $state(defaultInstance('github'));
  let token = $state('');
  let busy = $state(false);
  let error = $state('');

  const tokenUrl = $derived(tokenPage(kind, instance));

  function pickKind(k: ForgeKind) {
    kind = k;
    instance = defaultInstance(k);
    error = '';
  }

  async function add() {
    busy = true;
    error = '';
    try {
      const r = await api<{ account: ForgeAccount; repos: number }>('/api/v1/forge-accounts', {
        method: 'POST',
        json: { kind, url: normalizeInstance(instance), token: token.trim() },
      });
      token = '';
      oncreated(r.account, r.repos);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }
</script>

<div class="account-form">
  <div class="segmented" role="group" aria-label={t('accounts.kind')}>
    {#each FORGE_KINDS as k (k)}
      <button type="button" aria-pressed={kind === k} onclick={() => pickKind(k)}>
        {FORGE_ICONS[k]}
        {kindLabel(k)}
      </button>
    {/each}
  </div>
  <label class="field">
    <span>{t('forge.instance')}</span>
    <input
      type="text"
      class="mono"
      bind:value={instance}
      oninput={() => (error = '')}
      placeholder={kind === 'forgejo' ? 'git.example.org' : defaultInstance(kind)}
      autocomplete="off"
      spellcheck="false"
    />
  </label>
  <label class="field">
    <span>{t('forge.token')}</span>
    <input
      type="password"
      class="mono"
      bind:value={token}
      oninput={() => (error = '')}
      autocomplete="off"
      spellcheck="false"
    />
  </label>
  {#if tokenUrl}
    <p class="small">
      <a href={tokenUrl} target="_blank" rel="noreferrer">
        {t('forge.tokenLink', { host: host(normalizeInstance(instance || defaultInstance(kind))) })}
      </a>
    </p>
  {/if}
  <p class="small muted">{t(`forge.tokenHelp.${kind}`)}</p>
  <p class="banner warn small">{t('forge.privacy')}</p>
  {#if busy}<p class="small muted" role="status">⏳ {t('forge.checking')}</p>{/if}
  {#if error}<p class="banner warn small" role="alert">{error}</p>{/if}
  <div class="row end">
    {#if oncancel}<button type="button" class="btn" onclick={oncancel}>{t('common.cancel')}</button>{/if}
    <button
      type="button"
      class="btn primary"
      disabled={busy || !token.trim() || (kind === 'forgejo' && !instance.trim())}
      onclick={add}
    >
      {t('accounts.add')}
    </button>
  </div>
</div>

<style>
  .account-form {
    display: grid;
    gap: 12px;
  }
  .mono {
    font-family: ui-monospace, monospace;
    font-size: 0.9rem;
  }
  .field {
    margin-bottom: 0;
  }
  .banner {
    margin: 0;
  }
  .end {
    justify-content: flex-end;
  }
  p {
    margin: 0;
  }
</style>

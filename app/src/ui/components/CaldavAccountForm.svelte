<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import { api } from '../../lib/sync/client';
  import { ICLOUD, type CaldavAccount, type RemoteCalendar } from '../../lib/caldav';

  /**
   * Adds a CalDAV account (iCloud or another server). The server checks it by listing its
   * calendars, keeps the password encrypted, and the account can then feed any tracker.
   */
  let {
    oncreated,
    oncancel,
  }: { oncreated: (account: CaldavAccount, calendars: RemoteCalendar[]) => void; oncancel?: () => void } = $props();

  let service = $state<'icloud' | 'other'>('icloud');
  let davServer = $state('');
  let username = $state('');
  let password = $state('');
  let busy = $state(false);
  let error = $state('');

  async function add() {
    busy = true;
    error = '';
    try {
      const r = await api<{ account: CaldavAccount; calendars: RemoteCalendar[] }>('/api/v1/caldav-accounts', {
        method: 'POST',
        json: {
          server: service === 'icloud' ? ICLOUD : davServer.trim(),
          username: username.trim(),
          password: password.trim(),
        },
      });
      password = '';
      oncreated(r.account, r.calendars);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }
</script>

<div class="account-form">
  <div class="field">
    <span>{t('cal.dav.service')}</span>
    <div class="segmented">
      <button type="button" aria-pressed={service === 'icloud'} onclick={() => (service = 'icloud')}>
        {t('cal.dav.icloud')}
      </button>
      <button type="button" aria-pressed={service === 'other'} onclick={() => (service = 'other')}>
        {t('cal.dav.other')}
      </button>
    </div>
  </div>
  {#if service === 'other'}
    <label class="field">
      <span>{t('cal.dav.server')}</span><input
        type="text"
        class="mono"
        bind:value={davServer}
        placeholder="https://cloud.example.org/remote.php/dav"
        autocomplete="off"
        spellcheck="false"
      />
    </label>
  {/if}
  <label class="field">
    <span>{t(service === 'icloud' ? 'cal.dav.userIcloud' : 'cal.dav.user')}</span><input
      type="text"
      bind:value={username}
      oninput={() => (error = '')}
      autocomplete="off"
      spellcheck="false"
    />
  </label>
  <label class="field">
    <span>{t(service === 'icloud' ? 'cal.dav.passwordIcloud' : 'cal.dav.password')}</span><input
      type="password"
      bind:value={password}
      oninput={() => (error = '')}
      autocomplete="new-password"
    />
  </label>
  {#if service === 'icloud'}
    <p class="small">
      <a href="https://account.apple.com/account/manage" target="_blank" rel="noreferrer">{t('cal.dav.appPassword')}</a>
    </p>
  {/if}
  <p class="banner warn small">{t('cal.dav.privacy')}</p>
  {#if busy}<p class="small muted" role="status">⏳ {t('cal.dav.checking')}</p>{/if}
  {#if error}<p class="banner warn small" role="alert">{error}</p>{/if}
  <div class="row end">
    {#if oncancel}<button type="button" class="btn" onclick={oncancel}>{t('common.cancel')}</button>{/if}
    <button
      type="button"
      class="btn primary"
      disabled={busy || !username.trim() || !password.trim() || (service === 'other' && !davServer.trim())}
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

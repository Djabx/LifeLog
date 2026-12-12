<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import { toast } from '../../lib/state.svelte';
  import LichessPanel from '@connectors/lichess/app/LichessPanel.svelte';
  import { readAccount } from '@connectors/lichess/app/account';
  import { sync } from '../../lib/sync/sync.svelte';
  import ImportedSources from './ImportedSources.svelte';
  import ConnectorAccounts from './ConnectorAccounts.svelte';
  import AccountForm from './AccountForm.svelte';
  import { accountConnectors, MANIFESTS } from '../../lib/connectors/manifest';
  import type { Key } from '../../lib/i18n/fr';

  /**
   * The external accounts of the user (general settings): each is set once, with its token,
   * and can then feed several tiles. Each tile says which ones it uses.
   */
  /** `conn:<id>`: a connector that is described by its manifest alone (Steam…). */
  let adding = $state<'pick' | 'lichess' | `conn:${string}` | null>(null);
  const connectors = accountConnectors();
  /** Changes when such an account was added, so the list is read again. */
  let connectorsStamp = $state(0);
  let connectorCount = $state(0);
  const adder = $derived(adding?.startsWith('conn:') ? MANIFESTS[adding.slice(5)] : null);
  const server = $derived(sync.mode === 'server' && !!sync.user);
  /** Without a server, Lichess is read by this device: it shows once an account is set. */
  let soloLichess = $state(!!readAccount().username);
</script>

<p class="small muted" style="margin-top:0">{server ? t('accounts.help') : t('accounts.helpSolo')}</p>
{#if server || soloLichess || adding === 'lichess'}<h3 class="head">{t('accounts.live')}</h3>{/if}
{#if server}<p class="small muted" style="margin:0 0 8px">{t('accounts.live.help')}</p>{/if}
{#if server}
  <ul class="list card accounts">
    <ConnectorAccounts reload={connectorsStamp} bind:count={connectorCount} />
  </ul>
  {#if !connectorCount && !adding}
    <p class="small muted">{t('forge.overview.none')}</p>
  {/if}
{:else if soloLichess || adding === 'lichess'}
  <LichessPanel
    onchange={(has) => {
      soloLichess = has;
      adding = null;
    }}
  />
{/if}
{#if adder}
  <div class="card add">
    <AccountForm
      form={adder.form!}
      oncreated={() => {
        const name = t(adder.origin as Key);
        adding = null;
        connectorsStamp++;
        toast(t('accounts.added.connector', { name }), { icon: adder.icon });
      }}
      oncancel={() => (adding = null)}
    />
  </div>
{:else if adding === 'pick'}
  <div class="pick add" role="group" aria-label={t('accounts.pick')}>
    <p class="small muted" style="margin:0">{t('accounts.pick')}</p>
    {#if server}
      {#each connectors as m (m.id)}
        <button class="opt" onclick={() => (adding = `conn:${m.id}`)}>
          {m.icon}
          <span><b>{t(m.origin as Key)}</b><small>{t(m.form!.intro as Key)}</small></span>
        </button>
      {/each}
    {/if}
    {#if !server}
      <button class="opt" onclick={() => (adding = 'lichess')}>
        ♟️ <span><b>{t('lichess.title')}</b><small>{t('accounts.kind.lichess.solo')}</small></span>
      </button>
    {/if}
    <button class="btn small" onclick={() => (adding = null)}>{t('common.cancel')}</button>
  </div>
{:else if adding === null && (server || !soloLichess)}
  <div class="row add-btn">
    <button class="btn primary small" onclick={() => (adding = 'pick')}>＋ {t('accounts.addAny')}</button>
  </div>
{/if}
{#if !server}<p class="small muted">{t('accounts.soloHint')}</p>{/if}
<ImportedSources />

<style>
  .head {
    margin: 0 0 4px;
    font-size: 1rem;
  }
  .accounts {
    padding: 0 16px;
  }
  .accounts:not(:has(li)) {
    display: none;
  }
  .add {
    padding: 14px 16px;
    margin-top: 10px;
  }
  .add-btn {
    margin-top: 10px;
    flex-wrap: wrap;
  }
  .pick {
    display: grid;
    gap: 8px;
    margin-top: 10px;
  }
  .pick .opt {
    display: flex;
    gap: 10px;
    align-items: center;
    text-align: left;
    padding: 10px 12px;
    border: 1.5px solid var(--border);
    border-radius: 14px;
    background: var(--surface);
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .pick .opt small {
    display: block;
    color: var(--muted);
  }
</style>

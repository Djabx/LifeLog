<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import { app, toast } from '../../lib/state.svelte';
  import { api } from '../../lib/sync/client';
  import { go } from '../../lib/router.svelte';
  import { FORGE_ICONS, forgeName, type ForgeAccount, type ForgeKind, type ForgeLink } from '../../lib/forges';
  import ForgeAccountForm from './ForgeAccountForm.svelte';

  /**
   * The external accounts of the user (general settings): each is set once, with its token,
   * and can then feed several trackers. Each tracker says which ones it uses.
   */
  let accounts = $state<ForgeAccount[]>([]);
  let links = $state<ForgeLink[]>([]);
  let adding = $state(false);

  const kindLabel = (k: ForgeKind) => t(`forge.kind.${k}`);
  const nameOf = (a: ForgeAccount) => forgeName(a, kindLabel(a.kind));
  const trackerName = (id: string) => app.trackers.find((x) => x.id === id)?.name ?? id;

  async function load() {
    try {
      const [a, l] = await Promise.all([
        api<{ accounts: ForgeAccount[] }>('/api/v1/forge-accounts'),
        api<{ forges: ForgeLink[] }>('/api/v1/forges'),
      ]);
      accounts = a.accounts;
      links = l.forges;
    } catch {
      /* offline, or a server without forge accounts */
    }
  }
  $effect(() => void load());

  function created(a: ForgeAccount, repos: number) {
    adding = false;
    toast(t('accounts.added', { name: nameOf(a), repos }), { icon: FORGE_ICONS[a.kind] });
    void load();
  }

  async function remove(a: ForgeAccount, used: ForgeLink[]) {
    const msg = used.length ? t('accounts.removeConfirmUsed', { name: nameOf(a), trackers: used.map((l) => trackerName(l.tracker_id)).join(', ') }) : t('accounts.removeConfirm', { name: nameOf(a) });
    if (!confirm(msg)) return;
    try {
      await api(`/api/v1/forge-accounts/${a.id}`, { method: 'DELETE' });
      toast(t('accounts.removed'));
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    }
  }
</script>

<h3>{t('accounts.title')}</h3>
<p class="small muted">{t('accounts.help')}</p>
{#if accounts.length}
  <ul class="list card accounts">
    {#each accounts as a (a.id)}
      {@const used = links.filter((l) => l.account_id === a.id)}
      <li>
        <div class="row">
          <span class="grow">
            {FORGE_ICONS[a.kind]} <strong>{nameOf(a)}</strong>
            <br /><span class="small muted">{used.length ? t('accounts.usedBy') : t('accounts.unused')}</span>
          </span>
          <button class="btn small danger" onclick={() => remove(a, used)}>{t('accounts.remove')}</button>
        </div>
        {#each used as l (l.id)}
          <div class="row use">
            <span class="grow small">{trackerName(l.tracker_id)}{#if l.last_error}<span class="muted"> · ⚠️ {l.last_error}</span>{/if}</span>
            <button class="btn small" onclick={() => go(`t/${l.tracker_id}/edit?fold=forges`)}>✏️ {t('forge.overview.open')}</button>
          </div>
        {/each}
      </li>
    {/each}
  </ul>
{:else if !adding}
  <p class="small muted">{t('forge.overview.none')}</p>
{/if}
{#if adding}
  <div class="card add"><ForgeAccountForm oncreated={created} oncancel={() => (adding = false)} /></div>
{:else}
  <button class="btn small add-btn" onclick={() => (adding = true)}>＋ {t('accounts.addForge')}</button>
{/if}

<style>
  .accounts { padding: 0 16px; }
  .accounts li { padding: 10px 0; display: grid; gap: 6px; }
  .use { padding-left: 26px; }
  .add { padding: 14px 16px; margin-top: 10px; }
  .add-btn { margin-top: 10px; }
</style>

<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import { app, toast } from '../../lib/state.svelte';
  import { api } from '../../lib/sync/client';
  import { go } from '../../lib/router.svelte';
  import { FORGE_ICONS, forgeDefaultName, forgeIcon, forgeName, type ForgeAccount, type ForgeKind, type ForgeLink } from '../../lib/forges';
  import ForgeAccountForm from './ForgeAccountForm.svelte';
  import { caldavName, type CaldavAccount, type RemoteCalendar } from '../../lib/caldav';
  import CaldavAccountForm from './CaldavAccountForm.svelte';
  import SourceLookForm from './SourceLookForm.svelte';
  import { loadSources } from '../../lib/sources.svelte';

  /**
   * The external accounts of the user (general settings): each is set once, with its token,
   * and can then feed several trackers. Each tracker says which ones it uses.
   */
  let accounts = $state<ForgeAccount[]>([]);
  let links = $state<ForgeLink[]>([]);
  let calAccounts = $state<CaldavAccount[]>([]);
  let feeds = $state<{ id: string; tracker_id: string; account_id: string | null; name: string; last_error: string | null }[]>([]);
  let adding = $state<'forge' | 'caldav' | null>(null);

  const kindLabel = (k: ForgeKind) => t(`forge.kind.${k}`);
  const nameOf = (a: ForgeAccount) => forgeName(a, kindLabel(a.kind));
  const calName = (a: CaldavAccount) => caldavName(a, t('cal.dav.icloud'));
  /** The forge account whose name and icon are being changed. */
  let looking = $state<string | null>(null);
  async function saveLook(a: ForgeAccount, name: string, icon: string) {
    await api(`/api/v1/forge-accounts/${a.id}`, { method: 'PATCH', json: { name: name || null, icon: icon || null } });
    looking = null;
    toast(t('look.saved'), { icon: icon || FORGE_ICONS[a.kind] });
    await Promise.all([load(), loadSources()]);
  }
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
    try {
      const [a, f] = await Promise.all([
        api<{ accounts: CaldavAccount[] }>('/api/v1/caldav-accounts'),
        api<{ calendars: typeof feeds }>('/api/v1/calendars'),
      ]);
      calAccounts = a.accounts;
      feeds = f.calendars;
    } catch {
      /* offline, or a server without CalDAV accounts */
    }
  }
  $effect(() => void load());

  function created(a: ForgeAccount, repos: number) {
    adding = null;
    toast(t('accounts.added', { name: nameOf(a), repos }), { icon: FORGE_ICONS[a.kind] });
    void load();
  }

  function calCreated(a: CaldavAccount, calendars: RemoteCalendar[]) {
    adding = null;
    toast(t('accounts.addedCaldav', { name: calName(a), calendars: calendars.length }), { icon: '📆' });
    void load();
  }

  /** The trackers an account feeds, each named once. */
  const trackersOf = (used: { tracker_id: string }[]) => [...new Set(used.map((l) => trackerName(l.tracker_id)))].join(', ');

  /** Asks twice: remove the account, then what to do with the entries it brought. */
  async function remove(path: string, msg: string, name: string) {
    if (!confirm(msg)) return;
    const trash = confirm(t('origin.trashAsk', { name }));
    try {
      await api(trash ? `${path}?entries=trash` : path, { method: 'DELETE' });
      toast(t('accounts.removed'));
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    }
  }
</script>

<h3>{t('accounts.title')}</h3>
<p class="small muted">{t('accounts.help')}</p>
{#if accounts.length || calAccounts.length}
  <ul class="list card accounts">
    {#each accounts as a (a.id)}
      {@const used = links.filter((l) => l.account_id === a.id)}
      <li>
        <div>
          {forgeIcon(a)} <strong>{nameOf(a)}</strong>
          <br /><span class="small muted">{used.length ? t('accounts.usedBy') : t('accounts.unused')}</span>
        </div>
        {#each used as l (l.id)}
          <div class="row use">
            <span class="grow small">{trackerName(l.tracker_id)}{#if l.last_error}<span class="muted"> · ⚠️ {l.last_error}</span>{/if}</span>
            <button class="btn small" onclick={() => go(`t/${l.tracker_id}/edit?fold=forges`)}>✏️ {t('forge.overview.open')}</button>
          </div>
        {/each}
        {#if looking === a.id}
          <SourceLookForm name={a.name} icon={a.icon} defaultName={forgeDefaultName(a, kindLabel(a.kind))} defaultIcon={FORGE_ICONS[a.kind]} onsave={(n, i) => saveLook(a, n, i)} oncancel={() => (looking = null)} />
        {/if}
        <div class="row acts">
          <button class="btn small" aria-expanded={looking === a.id} onclick={() => (looking = looking === a.id ? null : a.id)}>🎨 {t('look.edit')}</button>
          <button class="btn small danger" onclick={() => remove(`/api/v1/forge-accounts/${a.id}`, used.length ? t('accounts.removeConfirmUsed', { name: nameOf(a), trackers: trackersOf(used) }) : t('accounts.removeConfirm', { name: nameOf(a) }), nameOf(a))}>{t('accounts.remove')}</button>
        </div>
      </li>
    {/each}
    {#each calAccounts as a (a.id)}
      {@const used = feeds.filter((f) => f.account_id === a.id)}
      <li>
        <div class="row">
          <span class="grow">
            📆 <strong>{calName(a)}</strong>
            <br /><span class="small muted">{used.length ? t('accounts.usedBy') : t('accounts.unused')}</span>
          </span>
          <button class="btn small danger" onclick={() => remove(`/api/v1/caldav-accounts/${a.id}`, used.length ? t('accounts.removeConfirmCaldavUsed', { name: calName(a), trackers: trackersOf(used) }) : t('accounts.removeConfirmCaldav', { name: calName(a) }), calName(a))}>{t('accounts.remove')}</button>
        </div>
        {#each used as f (f.id)}
          <div class="row use">
            <span class="grow small">{trackerName(f.tracker_id)} · {f.name}{#if f.last_error}<span class="muted"> · ⚠️ {f.last_error}</span>{/if}</span>
            <button class="btn small" onclick={() => go(`t/${f.tracker_id}/edit?fold=calendar`)}>✏️ {t('forge.overview.open')}</button>
          </div>
        {/each}
      </li>
    {/each}
  </ul>
{:else if !adding}
  <p class="small muted">{t('forge.overview.none')}</p>
{/if}
{#if adding === 'forge'}
  <div class="card add"><ForgeAccountForm oncreated={created} oncancel={() => (adding = null)} /></div>
{:else if adding === 'caldav'}
  <div class="card add"><CaldavAccountForm oncreated={calCreated} oncancel={() => (adding = null)} /></div>
{:else}
  <div class="row add-btn">
    <button class="btn small" onclick={() => (adding = 'caldav')}>＋ 📆 {t('accounts.addCaldav')}</button>
    <button class="btn small" onclick={() => (adding = 'forge')}>＋ 🧑‍💻 {t('accounts.addForge')}</button>
  </div>
{/if}

<style>
  .accounts { padding: 0 16px; }
  .accounts li { padding: 10px 0; display: grid; gap: 6px; }
  .use { padding-left: 26px; }
  .accounts .row { flex-wrap: wrap; }
  .add { padding: 14px 16px; margin-top: 10px; }
  .add-btn { margin-top: 10px; flex-wrap: wrap; }
</style>

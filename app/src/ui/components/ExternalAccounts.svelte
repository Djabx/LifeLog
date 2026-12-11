<script lang="ts">
  import { lastError } from '../../lib/server-errors';
  import { iconOf, isTrashed, kindLabel, nameOf, trackerName } from '../../lib/account-names';
  import { t } from '../../lib/i18n/index.svelte';
  import { app, toast } from '../../lib/state.svelte';
  import { api } from '../../lib/sync/client';
  import { go } from '../../lib/router.svelte';
  import {
    FORGE_ICONS,
    forgeDefaultName,
    forgeIcon,
    forgeName,
    type ForgeAccount,
    type ForgeKind,
    type ForgeLink,
  } from '../../lib/forges';
  import ForgeAccountForm from './ForgeAccountForm.svelte';
  import { calName, caldavName, type CaldavAccount, type RemoteCalendar } from '@connectors/calendar/app/caldav';
  import CaldavAccountForm from '@connectors/calendar/app/CaldavAccountForm.svelte';
  import LichessServer from '@connectors/lichess/app/LichessServer.svelte';
  import LichessPanel from '@connectors/lichess/app/LichessPanel.svelte';
  import { readAccount } from '@connectors/lichess/app/account';
  import { sync } from '../../lib/sync/sync.svelte';
  import { lookOf } from '../../lib/sources.svelte';
  import ImportedSources from './ImportedSources.svelte';
  import ConnectorAccounts from './ConnectorAccounts.svelte';
  import AccountForm from './AccountForm.svelte';
  import { accountConnectors, MANIFESTS } from '../../lib/connectors/manifest';
  import type { Key } from '../../lib/i18n/fr';
  import SourceRow from './SourceRow.svelte';
  import StreamTicks from './StreamTicks.svelte';
  import ReadEvery from './ReadEvery.svelte';
  import CalendarTicks from './CalendarTicks.svelte';
  import { makeTracker } from '../../lib/connectors/streams';
  import { db } from '../../lib/db/client';
  import { syncNow } from '../../lib/sync/client';
  import type { Stream } from '../../lib/connectors/manifest';
  import { fmtDateTime } from '../../lib/i18n/index.svelte';

  /**
   * The external accounts of the user (general settings): each is set once, with its token,
   * and can then feed several trackers. Each tracker says which ones it uses.
   */
  let accounts = $state<ForgeAccount[]>([]);
  let links = $state<ForgeLink[]>([]);
  let calAccounts = $state<CaldavAccount[]>([]);
  let feeds = $state<
    {
      id: string;
      tracker_id: string;
      account_id: string | null;
      name: string;
      last_error: string | null;
      last_sync_at?: string | null;
    }[]
  >([]);
  /** Whether the server reads a Lichess account (it is a row of the same list). */
  let lichessHas = $state(false);
  /** `conn:<id>`: a connector that is described by its manifest alone (Steam…). */
  let adding = $state<'pick' | 'forge' | 'caldav' | 'lichess' | `conn:${string}` | null>(null);
  const connectors = accountConnectors();
  /** Changes when such an account was added, so the list is read again. */
  let connectorsStamp = $state(0);
  let connectorCount = $state(0);
  const adder = $derived(adding?.startsWith('conn:') ? MANIFESTS[adding.slice(5)] : null);
  const server = $derived(sync.mode === 'server' && !!sync.user);
  /** Without a server, Lichess is read by this device: it shows once an account is set. */
  let soloLichess = $state(!!readAccount().username);

  /** « Read on 10/12 at 08:30 », from the last reading of the links of an account. */
  const readSub = (used: { last_sync_at?: string | null }[]) => {
    const last = used.reduce<string>((m, l) => (l.last_sync_at && l.last_sync_at > m ? l.last_sync_at : m), '');
    return !used.length
      ? t('accounts.unused')
      : last
        ? t('accounts.lastRead', { when: fmtDateTime(last) })
        : t('accounts.neverRead');
  };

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
  $effect(() => {
    if (server) void load();
  });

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
  const trackersOf = (used: { tracker_id: string }[]) =>
    [...new Set(used.map((l) => trackerName(l.tracker_id)))].join(', ');

  /** The commits stream of the forge manifest: ticking it makes a counter and feeds it with this account. */
  const commits = MANIFESTS.forge.streams!;
  let forgeBusy = $state<string | null>(null);
  async function tickForge(a: ForgeAccount, st: Stream) {
    forgeBusy = a.id;
    try {
      const made = await makeTracker(st, {
        saveTracker: (input, fields) => db.write('saveTracker', input, fields),
        listFields: (id) => db.write('listFields', id),
      });
      // The server only links a counter it knows.
      await syncNow();
      await api('/api/v1/forges', { method: 'POST', json: { tracker_id: made.id, account_id: a.id } });
      toast(t('connector.linked'), { icon: FORGE_ICONS[a.kind] });
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    } finally {
      forgeBusy = null;
    }
  }
  async function untickForge(link: ForgeLink | undefined) {
    if (!link || !confirm(t('connector.unlinkConfirm'))) return;
    try {
      await api(`/api/v1/forges/${link.id}`, { method: 'DELETE' });
      toast(t('connector.unlinked'));
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    }
  }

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

<p class="small muted" style="margin-top:0">{server ? t('accounts.help') : t('accounts.helpSolo')}</p>
{#if server || soloLichess || adding === 'lichess'}<h3 class="head">{t('accounts.live')}</h3>{/if}
{#if server}<p class="small muted" style="margin:0 0 8px">{t('accounts.live.help')}</p>{/if}
{#if server}
  <ul class="list card accounts">
    {#each accounts as a (a.id)}
      {@const used = links.filter((l) => l.account_id === a.id)}
      <SourceRow
        lookKey={`forge:${a.id}`}
        icon={iconOf(a)}
        name={nameOf(a)}
        sub={readSub(used)}
        feeds={used.map((l) => ({ id: l.tracker_id, name: trackerName(l.tracker_id), error: lastError(l.last_error) }))}
        defaultName={forgeDefaultName(a, kindLabel(a.kind))}
        defaultIcon={FORGE_ICONS[a.kind]}
      >
        {#snippet settings()}
          <ReadEvery kind="forge" />
          <StreamTicks
            streams={commits}
            feeding={{ commits: used[0]?.tracker_id }}
            busy={forgeBusy === a.id ? 'commits' : null}
            ontick={(st) => tickForge(a, st)}
            onuntick={() => untickForge(used[0])}
          />
          {#each used.filter((l) => !isTrashed(l.tracker_id)) as l (l.id)}
            <button class="btn small" onclick={() => go(`t/${l.tracker_id}/edit?fold=forges`)}>
              ✏️ {trackerName(l.tracker_id)}
            </button>
          {/each}
          <button
            class="btn small danger"
            onclick={() =>
              remove(
                `/api/v1/forge-accounts/${a.id}`,
                used.length
                  ? t('accounts.removeConfirmUsed', { name: nameOf(a), trackers: trackersOf(used) })
                  : t('accounts.removeConfirm', { name: nameOf(a) }),
                nameOf(a),
              )}
          >
            {t('accounts.remove')}
          </button>
        {/snippet}
      </SourceRow>
    {/each}
    {#each calAccounts as a (a.id)}
      {@const used = feeds.filter((f) => f.account_id === a.id)}
      <SourceRow
        lookKey={`caldav:${a.id}`}
        icon={lookOf(`caldav:${a.id}`)?.icon || '📆'}
        name={lookOf(`caldav:${a.id}`)?.label || calName(a)}
        sub={readSub(used)}
        feeds={used.map((f) => ({
          id: f.tracker_id,
          name: `${trackerName(f.tracker_id)} · ${f.name}`,
          error: lastError(f.last_error),
        }))}
        defaultName={calName(a)}
        defaultIcon="📆"
      >
        {#snippet settings()}
          <ReadEvery kind="calendar" />
          <CalendarTicks account={a.id} {feeds} onchanged={load} />
          {#each used.filter((f) => !isTrashed(f.tracker_id)) as f (f.id)}
            <button class="btn small" onclick={() => go(`t/${f.tracker_id}/edit?fold=calendar`)}>
              ✏️ {trackerName(f.tracker_id)}
            </button>
          {/each}
          <button
            class="btn small danger"
            onclick={() =>
              remove(
                `/api/v1/caldav-accounts/${a.id}`,
                used.length
                  ? t('accounts.removeConfirmCaldavUsed', { name: calName(a), trackers: trackersOf(used) })
                  : t('accounts.removeConfirmCaldav', { name: calName(a) }),
                calName(a),
              )}
          >
            {t('accounts.remove')}
          </button>
        {/snippet}
      </SourceRow>
    {/each}
    <ConnectorAccounts reload={connectorsStamp} bind:count={connectorCount} />
    <LichessServer start={adding === 'lichess'} ondone={() => (adding = null)} bind:has={lichessHas} />
  </ul>
  {#if !accounts.length && !calAccounts.length && !lichessHas && !connectorCount && !adding}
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
{#if adding === 'forge'}
  <div class="card add"><ForgeAccountForm oncreated={created} oncancel={() => (adding = null)} /></div>
{:else if adder}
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
{:else if adding === 'caldav'}
  <div class="card add"><CaldavAccountForm oncreated={calCreated} oncancel={() => (adding = null)} /></div>
{:else if adding === 'pick'}
  <div class="pick add" role="group" aria-label={t('accounts.pick')}>
    <p class="small muted" style="margin:0">{t('accounts.pick')}</p>
    {#if server}
      <button class="opt" onclick={() => (adding = 'caldav')}>
        📆 <span><b>{t('accounts.kind.caldav')}</b><small>{t('accounts.kind.caldav.help')}</small></span>
      </button>
      <button class="opt" onclick={() => (adding = 'forge')}>
        🧑‍💻 <span><b>{t('accounts.kind.forge')}</b><small>{t('accounts.kind.forge.help')}</small></span>
      </button>
    {/if}
    {#if server}
      {#each connectors as m (m.id)}
        <button class="opt" onclick={() => (adding = `conn:${m.id}`)}>
          {m.icon}
          <span><b>{t(m.origin as Key)}</b><small>{t(m.form!.intro as Key)}</small></span>
        </button>
      {/each}
    {/if}
    <button class="opt" onclick={() => (adding = 'lichess')}>
      ♟️ <span>
        <b>{t('lichess.title')}</b><small>
          {server ? t('accounts.kind.lichess.server') : t('accounts.kind.lichess.solo')}
        </small>
      </span>
    </button>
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

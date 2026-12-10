<script lang="ts">
  import { app, tagSources, toast } from '../../lib/state.svelte';
  import { db } from '../../lib/db/client';
  import { api, syncNow } from '../../lib/sync/client';
  import { fmtDateTime, i18n, t } from '../../lib/i18n/index.svelte';
  import { PUZZLE_TOKEN_PAGE } from '../../lib/io/lichess';
  import { trackerFor, type Backend } from '../../lib/lichess';
  import { go } from '../../lib/router.svelte';
  import { chosenLook, lookOf, setLook } from '../../lib/sources.svelte';
  import SourceLookForm from './SourceLookForm.svelte';

  /**
   * The Lichess account when there is a server: the server reads it (games and puzzles) every
   * 30 minutes and keeps the token encrypted, so nothing is lost with a phone. The trackers are
   * made here, the server fills them.
   */
  let { start = false, ondone = () => {}, has = $bindable(false) }: { start?: boolean; ondone?: () => void; has?: boolean } = $props();

  interface Account {
    username: string;
    has_token: boolean;
    games_tracker: string | null;
    puzzles_tracker: string | null;
    last_sync_at: string | null;
    last_error: string | null;
    stats: { games: number; puzzles: number; added: number } | null;
    syncing: boolean;
  }

  let account = $state<Account | null>(null);
  $effect(() => {
    has = !!account;
  });
  let open = $state(false);
  /** The name and icon of Lichess in the journal are being changed. */
  let looking = $state(false);
  let name = $state('');
  let token = $state('');
  let games = $state(true);
  let puzzles = $state(false);
  let busy = $state(false);

  const backend: Backend = {
    getTracker: (id) => db.call('getTracker', id),
    listFields: (id) => db.call('listFields', id),
    saveTracker: (input, fields) => db.write('saveTracker', input, fields),
    importLichess: (id, items) => db.write('importLichess', id, items),
  };

  async function load() {
    try {
      account = (await api<{ account: Account | null }>('/api/v1/lichess')).account;
    } catch {
      /* offline, or a server without Lichess */
    }
  }
  $effect(() => void load());

  $effect(() => {
    if (start && !open) edit();
  });

  function edit() {
    name = account?.username ?? '';
    token = '';
    games = account ? !!account.games_tracker : true;
    puzzles = account ? !!account.puzzles_tracker : false;
    open = true;
  }

  /** The tracker already there, or a new one. The server needs the tracker to be synced first. */
  async function target(kind: 'game' | 'puzzle', wanted: boolean, current: string | null | undefined): Promise<string | null> {
    if (!wanted) return null;
    return (await trackerFor(kind, current ?? null, backend)).id;
  }

  async function save() {
    busy = true;
    try {
      const g = await target('game', games, account?.games_tracker);
      const p = await target('puzzle', puzzles, account?.puzzles_tracker);
      // The trackers just made reach the server with the next synchronisation.
      await syncNow();
      const res = await api<{ account: Account }>('/api/v1/lichess', {
        method: 'PUT',
        json: { username: name.trim(), token: token.trim(), games_tracker: g, puzzles_tracker: p, lang: i18n.lang },
      });
      account = res.account;
      open = false;
      ondone();
      toast(t('lichess.server.saved'), { icon: '♟️' });
      poll();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 8000);
    } finally {
      busy = false;
    }
  }

  async function readNow() {
    try {
      account = (await api<{ account: Account }>('/api/v1/lichess/sync', { method: 'POST' })).account;
      poll();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 8000);
    }
  }

  /** Looks again until the reading is over (the server does it in the background). */
  async function poll() {
    for (let i = 0; i < 60 && (i === 0 || account?.syncing); i++) {
      await new Promise((r) => setTimeout(r, 1500));
      await load();
    }
    await syncNow();
    await tagSources();
  }

  async function forget() {
    if (!confirm(t('lichess.server.removeConfirm'))) return;
    await api('/api/v1/lichess', { method: 'DELETE' });
    account = null;
    toast(t('lichess.forgotten'));
  }

  const trackerOf = (id: string | null) => app.trackers.find((x) => x.id === id);
  const needsToken = $derived(puzzles && !token.trim() && !account?.has_token);
</script>

<!-- A row of the accounts list (it renders inside the list of ExternalAccounts). -->
{#if account && !open}
  <li class="lich">
    <div class="row">
      <b class="grow">{lookOf('lichess')?.icon || '♟️'} {t('lichess.server.connected', { name: account.username })}</b>
      <button class="btn small" aria-expanded={looking} aria-label={t('look.edit')} onclick={() => (looking = !looking)}>🎨</button>
      <button class="btn small" onclick={edit}>✏️</button>
      <button class="btn small danger" onclick={forget}>{t('accounts.remove')}</button>
    </div>
    <p class="small muted" style="margin:4px 0">
      {account.syncing ? t('lichess.reading', { n: '…' }) : account.last_sync_at ? t('lichess.server.lastRead', { when: fmtDateTime(account.last_sync_at) }) : t('lichess.server.never')}
      {#if account.stats}· {t('lichess.server.counts', { games: account.stats.games, puzzles: account.stats.puzzles, added: account.stats.added })}{/if}
    </p>
    {#if looking}
      <SourceLookForm name={chosenLook('lichess')?.name ?? null} icon={chosenLook('lichess')?.icon ?? null} defaultName={t('lichess.origin')} defaultIcon="♟️" onsave={async (n, i) => { await setLook('lichess', n, i); looking = false; }} oncancel={() => (looking = false)} />
    {/if}
    {#if account.last_error}<p class="small danger" style="margin:4px 0">⚠️ {account.last_error}</p>{/if}
    <div class="row">
      <button class="btn small" disabled={account.syncing} onclick={readNow}>{t('lichess.server.sync')}</button>
      {#each [account.games_tracker, account.puzzles_tracker].map(trackerOf).filter((x) => !!x) as tr (tr.id)}
        <button class="btn small" onclick={() => go(`t/${tr.id}`)}>{tr.icon ?? ''} {tr.name}</button>
      {/each}
    </div>
  </li>
{:else if open}
  <li class="lich">
    <p class="small muted" style="margin-top:0">{t('lichess.server.help')}</p>
    <label class="field"><span>{t('lichess.user')}</span><input type="text" bind:value={name} autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="30" /></label>
    <label class="field"><span>{t('lichess.token')}</span><input type="password" bind:value={token} autocomplete="off" spellcheck="false" maxlength="100" /></label>
    <p class="small muted">
      {account?.has_token ? t('lichess.server.tokenKept') : t('lichess.token.help')}
      <a href={PUZZLE_TOKEN_PAGE} target="_blank" rel="noreferrer">{t('lichess.token.make')}</a>
    </p>
    <label class="check"><input type="checkbox" bind:checked={games} /> ♟️ {t('lichess.server.games')}</label>
    <label class="check"><input type="checkbox" bind:checked={puzzles} /> 🧩 {t('lichess.server.puzzles')}</label>
    {#if needsToken}<p class="small danger">{t('lichess.needToken')}</p>{/if}
    <p class="small muted">{t('lichess.rate.help')}</p>
    <div class="row">
      <button class="btn primary" disabled={busy || !name.trim() || needsToken || (!games && !puzzles)} onclick={save}>{t('lichess.save')}</button>
      <button class="btn" disabled={busy} onclick={() => { open = false; ondone(); }}>{t('common.cancel')}</button>
    </div>
  </li>
{/if}

<style>
  .lich { display: grid; gap: 6px; }
  .lich .row { flex-wrap: wrap; align-items: center; }
  .check { display: flex; align-items: center; gap: 8px; margin: 6px 0; }
</style>

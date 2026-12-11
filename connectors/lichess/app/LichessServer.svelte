<script lang="ts">
  import { lastError } from '@app/lib/server-errors';
  import { app, tagSources, toast } from '@app/lib/state.svelte';
  import { db } from '@app/lib/db/client';
  import { api, syncNow } from '@app/lib/sync/client';
  import { fmtDateTime, i18n, t } from '@app/lib/i18n/index.svelte';
  import { trackerFor, type Backend } from './account';
  import { go } from '@app/lib/router.svelte';
  import { lookOf } from '@app/lib/sources.svelte';
  import SourceRow from '@app/ui/components/SourceRow.svelte';
  import ReadEvery from '@app/ui/components/ReadEvery.svelte';
  import ConnectorForm from '@app/ui/components/ConnectorForm.svelte';
  import { formDefaults, MANIFESTS } from '@app/lib/connectors/manifest';

  /**
   * The Lichess account when there is a server: the server reads it (games and puzzles) every
   * 30 minutes and keeps the token encrypted, so nothing is lost with a phone. The trackers are
   * made here, the server fills them.
   */
  let {
    start = false,
    ondone = () => {},
    has = $bindable(false),
  }: { start?: boolean; ondone?: () => void; has?: boolean } = $props();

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
  const form = MANIFESTS.lichess.form!;
  let values = $state<Record<string, string | boolean>>(formDefaults(form));
  let valid = $state(false);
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
    values = {
      ...formDefaults(form),
      username: account?.username ?? '',
      ...(account ? { games: !!account.games_tracker, puzzles: !!account.puzzles_tracker } : {}),
    };
    open = true;
  }

  /** The tracker already there, or a new one. The server needs the tracker to be synced first. */
  async function target(
    kind: 'game' | 'puzzle',
    wanted: boolean,
    current: string | null | undefined,
  ): Promise<string | null> {
    if (!wanted) return null;
    return (await trackerFor(kind, current ?? null, backend)).id;
  }

  async function save() {
    busy = true;
    try {
      const g = await target('game', values.games === true, account?.games_tracker);
      const p = await target('puzzle', values.puzzles === true, account?.puzzles_tracker);
      // The trackers just made reach the server with the next synchronisation.
      await syncNow();
      const res = await api<{ account: Account }>('/api/v1/lichess', {
        method: 'PUT',
        json: {
          username: String(values.username).trim(),
          token: String(values.token).trim(),
          games_tracker: g,
          puzzles_tracker: p,
          lang: i18n.lang,
        },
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
</script>

<!-- A row of the accounts list (it renders inside the list of ExternalAccounts). -->
{#if account && !open}
  <SourceRow
    lookKey="lichess"
    icon={lookOf('lichess')?.icon || '♟️'}
    name={lookOf('lichess')?.label || t('lichess.server.connected', { name: account.username })}
    sub={(account.syncing
      ? t('lichess.reading', { n: '…' })
      : account.last_sync_at
        ? t('lichess.server.lastRead', { when: fmtDateTime(account.last_sync_at) })
        : t('lichess.server.never')) +
      (account.stats
        ? ' · ' +
          t('lichess.server.counts', {
            games: account.stats.games,
            puzzles: account.stats.puzzles,
            added: account.stats.added,
          })
        : '')}
    feeds={[account.games_tracker, account.puzzles_tracker]
      .map(trackerOf)
      .filter((x) => !!x)
      .map((x) => ({ id: x.id, name: x.name, error: null }))}
    defaultName={t('lichess.server.connected', { name: account.username })}
    defaultIcon="♟️"
  >
    {#snippet settings()}
      <ReadEvery kind="lichess" />
      {#if account?.last_error}<p class="small danger" style="margin:0">⚠️ {lastError(account.last_error)}</p>{/if}
      <div class="row">
        <button class="btn small" disabled={account?.syncing} onclick={readNow}>{t('lichess.server.sync')}</button>
        <button class="btn small" onclick={edit}>✏️ {t('common.edit')}</button>
        <button class="btn small danger" onclick={forget}>{t('accounts.remove')}</button>
      </div>
    {/snippet}
  </SourceRow>
{:else if open}
  <li class="lich">
    <ConnectorForm {form} bind:values bind:valid stored={{ token: !!account?.has_token }} />
    <div class="row">
      <button class="btn primary" disabled={busy || !valid} onclick={save}>{t('lichess.save')}</button>
      <button
        class="btn"
        disabled={busy}
        onclick={() => {
          open = false;
          ondone();
        }}
      >
        {t('common.cancel')}
      </button>
    </div>
  </li>
{/if}

<style>
  .lich {
    display: grid;
    gap: 6px;
  }
  .lich .row {
    flex-wrap: wrap;
    align-items: center;
  }
</style>

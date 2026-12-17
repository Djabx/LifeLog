<script lang="ts">
  import { choose, confirmAction } from '../../lib/confirm.svelte';
  import { lastError } from '../../lib/server-errors';
  import { t, fmtDateTime } from '../../lib/i18n/index.svelte';
  import type { Key } from '../../lib/i18n/fr';
  import {
    accountConnectors,
    formDefaults,
    type Form,
    type Manifest,
    type Stream,
  } from '../../lib/connectors/manifest';
  import { submitBody } from '../../lib/connectors/form-hooks';
  import { app, toast } from '../../lib/state.svelte';
  import { api, syncNow as syncServer } from '../../lib/sync/client';
  import { db } from '../../lib/db/client';
  import { makeTile, streamOfLink } from '../../lib/connectors/streams';
  import { lookOf } from '../../lib/sources.svelte';
  import { detailOf } from '../../lib/connectors/detail';
  import { tileName } from '../../lib/account-names';
  import SourceRow from './SourceRow.svelte';
  import StreamTicks from './StreamTicks.svelte';
  import ReadEvery from './ReadEvery.svelte';
  import DiscoveredTicks from './DiscoveredTicks.svelte';
  import ConnectorDiagnostics from './ConnectorDiagnostics.svelte';

  /**
   * The accounts of the connectors that are described by their manifest alone (Steam…), as rows of
   * the external accounts: whatever the connector, the same row (name and icon, last reading, the
   * tiles it feeds, read now, remove). Adding one is `AccountForm` with the manifest's `form`,
   * done by the picker of the parent.
   */
  interface Link {
    id: string;
    tile_id: string;
    settings?: Record<string, string | boolean | null>;
  }
  interface Account {
    id: string;
    name: string;
    last_sync_at: string | null;
    last_error: string | null;
    stats?: Record<string, number> | null;
    settings?: Record<string, unknown>;
    links: Link[];
  }
  let {
    reload = 0,
    count = $bindable(0),
  }: {
    /** Changes when an account was added: read the list again. */
    reload?: number;
    /** How many accounts there are (the parent hides its "none yet" hint). */
    count?: number;
  } = $props();

  const connectors = accountConnectors();
  let accounts = $state<Record<string, Account[]>>({});
  const label = (m: Manifest) => t(m.origin as Key);

  let latest = 0;
  async function load() {
    // Only the newest reading counts: an older answer must not cover a newer one.
    const mine = ++latest;
    for (const m of connectors) {
      try {
        const r = (await api<{ accounts: Account[] }>(`/api/v1/connectors/${m.id}/accounts`)).accounts;
        if (mine === latest) accounts[m.id] = r;
      } catch {
        /* offline, or an older server */
      }
    }
  }
  $effect(() => {
    void reload;
    void load();
  });
  $effect(() => {
    count = Object.values(accounts).reduce((n, a) => n + a.length, 0);
  });

  /** When it was read, how it went (the figures the connector keeps, worded by its manifest) and what failed. */
  function sub(m: Manifest, a: Account): string {
    const when = a.last_sync_at
      ? t('accounts.lastRead', { when: fmtDateTime(a.last_sync_at) })
      : t('accounts.neverRead');
    const error = lastError(a.last_error);
    const figures = m.stats && a.stats ? t(m.stats as Key, a.stats) : '';
    return [!a.links.length ? t('accounts.unused') : when, error ? `⚠️ ${error}` : figures].filter(Boolean).join(' · ');
  }

  async function syncNow(m: Manifest, a: Account) {
    try {
      await api(`/api/v1/connectors/${m.id}/accounts/${a.id}/sync`, { method: 'POST' });
      toast(t('accounts.reading', { name: a.name }), { icon: m.icon });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    }
  }

  // ----- the streams of an account: ticking one makes its tile and feeds it -----
  /** The streams being ticked or unticked (`<account>/<stream>`): several at once, each only once. */
  let busy = $state<string[]>([]);
  const hold = (k: string) => (busy = [...busy, k]);
  const release = (k: string) => (busy = busy.filter((x) => x !== k));
  /** The tile made for a stream whose link failed: a retry feeds it instead of making a second one. */
  const made: Record<string, string> = {};
  /** The link that feeds a stream: the one whose settings are the stream's (a connector with one stream has no settings to tell). */
  const linkOf = (m: Manifest, a: Account, s: Stream) =>
    a.links.find((l) => (m.streams!.length === 1 ? true : streamOfLink(m, l.settings ?? {})?.key === s.key));
  /** Makes the tile of a stream, sends it to the server and links it. */
  async function tick(m: Manifest, a: Account, s: Stream) {
    const key = `${a.id}/${s.key}`;
    if (busy.includes(key)) return;
    hold(key);
    try {
      const settings = submitBody(m.settings as Form, { ...formDefaults(m.settings as Form), ...s.settings });
      made[key] ??= (
        await makeTile(
          s,
          {
            saveTile: (input, fields) => db.write('saveTile', input, fields),
            listFields: (id) => db.write('listFields', id),
          },
          detailOf(m, a.settings)?.text,
        )
      ).id;
      // The server only links a tile it knows.
      await syncServer();
      await api(`/api/v1/connectors/${m.id}/links`, {
        method: 'POST',
        json: { account_id: a.id, tile_id: made[key], settings },
      });
      delete made[key];
      toast(t('connector.linked'), { icon: m.icon });
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    } finally {
      release(`${a.id}/${s.key}`);
    }
  }
  /** Stops feeding the tile; what it holds stays. */
  async function untick(m: Manifest, a: Account, s: Stream) {
    const l = linkOf(m, a, s);
    if (!l || !(await confirmAction(t('connector.unlinkConfirm'), t('connector.unlinkKeep'), false))) return;
    const key = `${a.id}/${s.key}`;
    if (busy.includes(key)) return;
    hold(key);
    try {
      await api(`/api/v1/connectors/${m.id}/links/${l.id}`, { method: 'DELETE' });
      toast(t('connector.unlinked'));
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    } finally {
      release(`${a.id}/${s.key}`);
    }
  }

  /** The key of the look of an account: the manifest's `source.key`, with `<account>` or `<calendar>` the account's id. */
  const lookKey = (m: Manifest, a: Account) => m.source.key.replace(/<[a-z]+>/, a.id);
  /** How an account is named: « Steam · Gabe », or by itself when each account has its own source (« GitHub · alex »). */
  const defaultName = (m: Manifest, a: Account) =>
    trashable(m) ? [a.name, detailOf(m, a.settings)?.text].filter(Boolean).join(' · ') : `${label(m)} · ${a.name}`;
  const nameOf = (m: Manifest, a: Account) =>
    trashable(m)
      ? lookOf(lookKey(m, a))?.label || defaultName(m, a)
      : `${lookOf(lookKey(m, a))?.label || label(m)} · ${a.name}`;
  /** Whether what the account brought says which account it came from, so that it can be sent to the trash with it. */
  const trashable = (m: Manifest) => m.source.key.includes('<');

  /** One question with a button per outcome: remove the account and keep what it brought, or trash it too. */
  async function remove(m: Manifest, a: Account) {
    const tiles = [...new Set(a.links.map((l) => tileName(l.tile_id)))].join(', ');
    const msg = a.links.length
      ? t('accounts.removeConfirmUsed', { name: a.name, tiles })
      : t('accounts.removeConfirm', { name: a.name });
    const choice = await choose(
      msg,
      trashable(m)
        ? [
            { label: t('accounts.removeKeep'), value: 'keep' },
            {
              label: t('accounts.removeTrash'),
              value: 'trash',
              danger: true,
              fallback: t('origin.trashAsk', { name: a.name }),
            },
          ]
        : [{ label: t('accounts.remove'), value: 'keep', danger: true }],
    );
    if (!choice) return;
    const trash = choice === 'trash';
    try {
      await api(`/api/v1/connectors/${m.id}/accounts/${a.id}${trash ? '?entries=trash' : ''}`, {
        method: 'DELETE',
      });
      toast(t('accounts.removed'));
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    }
  }
</script>

{#each connectors as m (m.id)}
  {#each accounts[m.id] ?? [] as a (a.id)}
    {@const error = lastError(a.last_error)}
    <SourceRow
      lookKey={lookKey(m, a)}
      icon={lookOf(lookKey(m, a))?.icon || m.icon}
      name={nameOf(m, a)}
      sub={sub(m, a)}
      detail={detailOf(m, a.settings)}
      feeds={[...new Set(a.links.map((l) => l.tile_id))].map((id) => ({ id, name: tileName(id), error }))}
      defaultName={defaultName(m, a)}
      defaultIcon={m.icon}
    >
      {#snippet diagnostics()}
        <ConnectorDiagnostics
          {m}
          account={a}
          tiles={[...new Set(a.links.map((l) => tileName(l.tile_id)))]}
          onreread={() => syncNow(m, a)}
        />
      {/snippet}
      {#snippet settings()}
        <ReadEvery kind={m.id} />
        {#if m.discover}
          <DiscoveredTicks {m} account={a.id} links={a.links} onchanged={load} />
        {:else if m.streams?.length}
          <StreamTicks
            streams={m.streams}
            feeding={Object.fromEntries(m.streams.map((st) => [st.key, linkOf(m, a, st)?.tile_id]))}
            busy={busy.filter((k) => k.startsWith(`${a.id}/`)).map((k) => k.slice(a.id.length + 1))}
            ontick={(st) => tick(m, a, st)}
            onuntick={(st) => untick(m, a, st)}
          />
        {/if}
        <button class="btn small" onclick={() => syncNow(m, a)}>{t('accounts.syncNow')}</button>
        <button class="btn small danger" onclick={() => remove(m, a)}>{t('accounts.remove')}</button>
      {/snippet}
    </SourceRow>
  {/each}
{/each}

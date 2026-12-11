<script lang="ts">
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
  import { makeTracker, streamOfLink } from '../../lib/connectors/streams';
  import { lookOf } from '../../lib/sources.svelte';
  import { trackerName } from '../../lib/account-names';
  import SourceRow from './SourceRow.svelte';

  /**
   * The accounts of the connectors that are described by their manifest alone (Steam…), as rows of
   * the external accounts: whatever the connector, the same row (name and icon, last reading, the
   * trackers it feeds, read now, remove). Adding one is `AccountForm` with the manifest's `form`,
   * done by the picker of the parent.
   */
  interface Link {
    id: string;
    tracker_id: string;
    settings?: Record<string, string | boolean | null>;
  }
  interface Account {
    id: string;
    name: string;
    last_sync_at: string | null;
    last_error: string | null;
    stats?: Record<string, number> | null;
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

  // ----- the streams of an account: ticking one makes its counter and feeds it -----
  let busy = $state<string | null>(null);
  /** The counter made for a stream whose link failed: a retry feeds it instead of making a second one. */
  const made: Record<string, string> = {};
  /** The link that feeds a stream: the one whose settings are the stream's (a connector with one stream has no settings to tell). */
  const linkOf = (m: Manifest, a: Account, s: Stream) =>
    a.links.find((l) => (m.streams!.length === 1 ? true : streamOfLink(m, l.settings ?? {})?.key === s.key));
  /** Makes the counter of a stream, sends it to the server and links it. */
  async function tick(m: Manifest, a: Account, s: Stream) {
    busy = `${a.id}/${s.key}`;
    try {
      const settings = submitBody(m.settings as Form, { ...formDefaults(m.settings as Form), ...s.settings });
      const key = `${a.id}/${s.key}`;
      made[key] ??= (
        await makeTracker(s, {
          saveTracker: (input, fields) => db.write('saveTracker', input, fields),
          listFields: (id) => db.write('listFields', id),
        })
      ).id;
      // The server only links a counter it knows.
      await syncServer();
      await api(`/api/v1/connectors/${m.id}/links`, {
        method: 'POST',
        json: { account_id: a.id, tracker_id: made[key], settings },
      });
      delete made[key];
      toast(t('connector.linked'), { icon: m.icon });
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    } finally {
      busy = null;
    }
  }
  /** Stops feeding the counter; what it holds stays. */
  async function untick(m: Manifest, a: Account, s: Stream) {
    const l = linkOf(m, a, s);
    if (!l || !confirm(t('connector.unlinkConfirm'))) return;
    busy = `${a.id}/${s.key}`;
    try {
      await api(`/api/v1/connectors/${m.id}/links/${l.id}`, { method: 'DELETE' });
      toast(t('connector.unlinked'));
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    } finally {
      busy = null;
    }
  }

  /** What it brought stays: the entries are the user's. */
  async function remove(m: Manifest, a: Account) {
    const trackers = [...new Set(a.links.map((l) => trackerName(l.tracker_id)))].join(', ');
    const msg = a.links.length
      ? t('accounts.removeConfirmUsed', { name: a.name, trackers })
      : t('accounts.removeConfirm', { name: a.name });
    if (!confirm(msg)) return;
    try {
      await api(`/api/v1/connectors/${m.id}/accounts/${a.id}`, { method: 'DELETE' });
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
      lookKey={m.source.key}
      icon={lookOf(m.source.key)?.icon || m.icon}
      name={`${lookOf(m.source.key)?.label || label(m)} · ${a.name}`}
      sub={sub(m, a)}
      feeds={a.links.map((l) => ({ id: l.tracker_id, name: trackerName(l.tracker_id), error }))}
      defaultName={`${label(m)} · ${a.name}`}
      defaultIcon={m.icon}
    >
      {#snippet settings()}
        {#if m.streams?.length}
          <fieldset class="streams">
            <legend class="small muted">{t('connector.streams')}</legend>
            {#each m.streams as st (st.key)}
              {@const l = linkOf(m, a, st)}
              <label class="stream">
                <input
                  type="checkbox"
                  checked={!!l}
                  disabled={busy === `${a.id}/${st.key}`}
                  onchange={() => (l ? untick(m, a, st) : tick(m, a, st))}
                />
                <span aria-hidden="true">{st.icon}</span>
                <span>{t(st.name as Key)}</span>
                {#if l}<span class="small muted">→ {trackerName(l.tracker_id)}</span>{/if}
              </label>
            {/each}
          </fieldset>
        {/if}
        <button class="btn small" onclick={() => syncNow(m, a)}>{t('accounts.syncNow')}</button>
        <button class="btn small danger" onclick={() => remove(m, a)}>{t('accounts.remove')}</button>
      {/snippet}
    </SourceRow>
  {/each}
{/each}

<style>
  .streams {
    display: grid;
    gap: 6px;
    flex-basis: 100%;
    border: 0;
    padding: 0;
    margin: 0;
  }
  .stream {
    display: flex;
    gap: 8px;
    align-items: center;
  }
</style>

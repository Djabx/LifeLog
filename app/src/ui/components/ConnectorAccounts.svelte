<script lang="ts">
  import { lastError } from '../../lib/server-errors';
  import { t, fmtDateTime } from '../../lib/i18n/index.svelte';
  import type { Key } from '../../lib/i18n/fr';
  import { accountConnectors, formDefaults, type Form, type Manifest } from '../../lib/connectors/manifest';
  import { submitBody } from '../../lib/connectors/form-hooks';
  import ConnectorForm from './ConnectorForm.svelte';
  import { app, toast } from '../../lib/state.svelte';
  import { api, syncNow as syncServer } from '../../lib/sync/client';
  import { db } from '../../lib/db/client';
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

  // ----- link a counter to an account (the same as from the counter's form, the other way round) -----
  let linking = $state<string | null>(null);
  let chosen = $state('');
  let valid = $state(false);
  let values = $state<Record<string, string | boolean>>({});
  let busy = $state(false);
  let linkError = $state('');
  /** The counters this account does not feed yet. */
  const free = (a: Account) =>
    app.trackers.filter((x) => !x.archived_at && !a.links.some((l) => l.tracker_id === x.id));
  /** The counter picked, or the first one when it is gone meanwhile (synced, archived, just linked). */
  const NEW = '+';
  /** The counter made for this link attempt: a retry after a failure feeds it instead of making a second one. */
  let made = $state<string | null>(null);
  const trackerOf = (m: Manifest, a: Account) =>
    m.new_tracker && (chosen === NEW || chosen === '')
      ? NEW
      : free(a).some((x) => x.id === chosen)
        ? chosen
        : (free(a)[0]?.id ?? '');
  /** Makes the counter the link will feed, from the manifest's spec for the settings chosen, and sends it to the server. */
  async function makeTracker(m: Manifest, body: Record<string, unknown>): Promise<string> {
    const nt = m.new_tracker!;
    const spec = nt.specs[String(body[nt.by] ?? '')] ?? Object.values(nt.specs)[0];
    const saved = await db.write(
      'saveTracker',
      {
        name: t(spec.name as Key),
        icon: spec.icon,
        color: null,
        polarity: 'neutral',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
        achievements: null,
        tile: null,
        show_next: null,
        span: null,
        display: null,
        manual: 0,
        grp: null,
      },
      spec.fields.map((f) => ({ name: t(f.name as Key), unit: f.unit ?? null })),
    );
    // The server only links a counter it knows.
    await syncServer();
    return saved.id;
  }
  function startLinking(m: Manifest, a: Account) {
    if (linking === a.id) {
      linking = null;
      return;
    }
    linking = a.id;
    chosen = m.new_tracker ? NEW : '';
    made = null;
    values = formDefaults(m.settings as Form);
    linkError = '';
  }
  async function link(m: Manifest, a: Account) {
    busy = true;
    linkError = '';
    try {
      const settings = submitBody(m.settings as Form, values);
      const picked = trackerOf(m, a);
      if (picked === NEW && !made) made = await makeTracker(m, settings);
      const trackerId = picked === NEW ? made! : picked;
      await api(`/api/v1/connectors/${m.id}/links`, {
        method: 'POST',
        json: { account_id: a.id, tracker_id: trackerId, settings },
      });
      toast(t('connector.linked'), { icon: m.icon });
      linking = null;
      await load();
    } catch (e) {
      linkError = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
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
        <button
          class="btn small"
          aria-expanded={linking === a.id}
          aria-controls={`link-${a.id}`}
          onclick={() => startLinking(m, a)}
        >
          <span aria-hidden="true">＋</span>
          {t('connector.linkTracker')}
        </button>
        {#if linking === a.id}
          <div class="linking" id={`link-${a.id}`}>
            {#if m.new_tracker || free(a).length}
              <label class="small">
                {t('connector.tracker')}
                <select value={trackerOf(m, a)} onchange={(e) => (chosen = e.currentTarget.value)}>
                  {#if m.new_tracker}<option value={NEW}>＋ {t('connector.newTracker')}</option>{/if}
                  {#each free(a) as tr (tr.id)}
                    <option value={tr.id}>{tr.icon ?? ''} {tr.name}</option>
                  {/each}
                </select>
              </label>
              <ConnectorForm form={m.settings as Form} bind:values bind:valid />
              <div class="row">
                <button
                  class="btn small primary"
                  disabled={busy || !valid || !trackerOf(m, a)}
                  onclick={() => link(m, a)}
                >
                  {t('connector.link')}
                </button>
                <button class="btn small" onclick={() => (linking = null)}>{t('common.cancel')}</button>
              </div>
              {#if linkError}<p class="banner warn small" role="alert">{linkError}</p>{/if}
            {:else}
              <p class="small muted">{t('connector.noTracker')}</p>
            {/if}
          </div>
        {/if}
        <button class="btn small" onclick={() => syncNow(m, a)}>{t('accounts.syncNow')}</button>
        <button class="btn small danger" onclick={() => remove(m, a)}>{t('accounts.remove')}</button>
      {/snippet}
    </SourceRow>
  {/each}
{/each}

<style>
  .linking {
    display: grid;
    gap: 8px;
    flex-basis: 100%;
  }
</style>

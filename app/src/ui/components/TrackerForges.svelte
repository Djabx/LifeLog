<script lang="ts">
  import { lastError } from '../../lib/server-errors';
  import { iconOf, kindLabel, nameOf } from '../../lib/account-names';
  import { fmtDate, fmtRelative, t } from '../../lib/i18n/index.svelte';
  import { clock, toast } from '../../lib/state.svelte';
  import { api, syncNow } from '../../lib/sync/client';
  import { sync } from '../../lib/sync/sync.svelte';
  import type { Tracker } from '../../lib/types';
  import {
    dayStart,
    FORGE_ICONS,
    forgeDefaultName,
    forgeIcon,
    forgeName,
    startOfYear,
    trackerForges,
    type ForgeAccount,
    type ForgeKind,
    type ForgeLink,
  } from '../../lib/forges';
  import ForgeAccountForm from './ForgeAccountForm.svelte';
  import SourceLookForm from './SourceLookForm.svelte';
  import { loadSources, chosenLook, setLook } from '../../lib/sources.svelte';

  /**
   * Forge accounts feeding one tracker (server mode): pick one of the accounts set in the
   * general settings (or add one here), the author addresses that count and where the
   * history starts. The server then turns each of the user's commits into an entry.
   */
  let { tracker, onnames, onlinked }: { tracker: Tracker; onnames?: (names: string[]) => void; onlinked?: () => void } =
    $props();

  const server = $derived(sync.mode === 'server' && !!sync.user);
  let links = $state<ForgeLink[]>([]);
  let accounts = $state<ForgeAccount[]>([]);
  let adding = $state(true);
  /** Adding a new forge account, inline. */
  let newAccount = $state(false);
  let busy = $state(false);
  let error = $state('');

  let accountId = $state<string | null>(null);
  let emails = $state<{ email: string; on: boolean }[]>([]);
  let extra = $state('');
  let history = $state<'all' | 'since' | 'now'>('since');
  // svelte-ignore state_referenced_locally
  let sinceDay = $state(startOfYear(clock.now));
  /** The link whose addresses are being changed. */
  let editing = $state<string | null>(null);
  let editEmails = $state('');

  /** Accounts not feeding this tracker yet. */
  const free = $derived(accounts.filter((a) => !links.some((l) => l.account_id === a.id)));

  let poll: ReturnType<typeof setTimeout> | undefined;
  async function load() {
    clearTimeout(poll);
    try {
      const [l, a] = await Promise.all([
        api<{ forges: ForgeLink[] }>('/api/v1/forges'),
        api<{ accounts: ForgeAccount[] }>('/api/v1/forge-accounts'),
      ]);
      const mine = trackerForges(l.forges, tracker.id);
      // A reading just ended: its entries are on the server, bring them here.
      if (links.some((x) => x.syncing && mine.find((y) => y.id === x.id && !y.syncing))) void syncNow();
      links = mine;
      accounts = a.accounts;
      if (!links.length) adding = true;
      if (accountId && !free.some((x) => x.id === accountId)) accountId = null;
      if (!accountId && free.length === 1) choose(free[0]);
      onnames?.(links.map(nameOf));
      // A first reading can take a few minutes: follow it.
      if (links.some((x) => x.syncing)) poll = setTimeout(() => void load(), 3000);
    } catch {
      /* offline */
    }
  }
  $effect(() => {
    if (server) {
      adding = false;
      void load();
    }
    return () => clearTimeout(poll);
  });

  function choose(a: ForgeAccount) {
    accountId = a.id;
    emails = a.emails.map((email) => ({ email, on: true }));
    error = '';
  }

  function created(a: ForgeAccount, repos: number) {
    newAccount = false;
    toast(t('accounts.added', { name: nameOf(a), repos }), { icon: FORGE_ICONS[a.kind] });
    accounts = [...accounts.filter((x) => x.id !== a.id), a];
    choose(a);
  }

  async function run(fn: () => Promise<void>) {
    busy = true;
    error = '';
    try {
      await fn();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  function addEmail() {
    const e = extra.trim().toLowerCase();
    if (e.includes('@') && !emails.some((x) => x.email === e)) emails = [...emails, { email: e, on: true }];
    extra = '';
  }

  const chosen = $derived(emails.filter((e) => e.on).map((e) => e.email));

  const link = () =>
    run(async () => {
      // The server only knows trackers it has received.
      await syncNow();
      const since = history === 'all' ? null : history === 'now' ? new Date().toISOString() : dayStart(sinceDay);
      const r = await api<{ forge: ForgeLink }>('/api/v1/forges', {
        method: 'POST',
        json: { tracker_id: tracker.id, account_id: accountId, emails: chosen, since },
      });
      toast(t('forge.linkedToast', { name: nameOf(r.forge) }), { icon: FORGE_ICONS[r.forge.kind] });
      accountId = null;
      emails = [];
      adding = false;
      onlinked?.();
      await load();
    });

  const syncLink = (l: ForgeLink) =>
    run(async () => {
      await api(`/api/v1/forges/${l.id}/sync`, { method: 'POST' });
      await load();
    });

  function openEmails(l: ForgeLink) {
    editing = editing === l.id ? null : l.id;
    editEmails = l.emails.join('\n');
  }

  const saveEmails = (l: ForgeLink) =>
    run(async () => {
      const list = editEmails.split(/[\s,;]+/).filter(Boolean);
      await api(`/api/v1/forges/${l.id}`, { method: 'PATCH', json: { emails: list } });
      editing = null;
      await load();
    });

  /** The link whose account's name and icon are being changed. */
  let looking = $state<string | null>(null);
  async function saveLook(l: ForgeLink, name: string, icon: string) {
    await setLook(`forge:${l.account_id}`, name, icon);
    looking = null;
    toast(t('look.saved'), { icon: icon || FORGE_ICONS[l.kind] });
  }

  const reimport = (l: ForgeLink) =>
    run(async () => {
      if (!confirm(t('reimport.confirmForge', { name: nameOf(l) }))) return;
      await api(`/api/v1/forges/${l.id}/reimport`, { method: 'POST' });
      toast(t('reimport.started', { name: nameOf(l) }), { icon: '♻️' });
      await load();
    });

  const unlink = (l: ForgeLink) =>
    run(async () => {
      if (!confirm(t('forge.unlinkConfirm', { name: nameOf(l) }))) return;
      const trash = confirm(t('origin.trashAsk', { name: nameOf(l) }));
      await api(`/api/v1/forges/${l.id}${trash ? '?entries=trash' : ''}`, { method: 'DELETE' });
      toast(t('forge.unlinked'));
      await load();
    });
</script>

<div class="forges">
  <p class="small muted intro">{t('forge.intro')}</p>

  {#if !server}
    <p class="banner small">{t('forge.needServer')}</p>
  {:else}
    {#each links as l (l.id)}
      <div class="account">
        <div class="head">
          <span class="icon" aria-hidden="true">{iconOf(l)}</span>
          <b>{nameOf(l)}</b> <span class="pill">{kindLabel(l.kind)}</span>
        </div>
        <div class="small muted">
          {l.since ? t('forge.sinceDate', { date: fmtDate(l.since) }) : t('forge.allHistory')} · {l.emails.join(', ')}
        </div>
        {#if l.last_error}<div class="banner warn small">{lastError(l.last_error)}</div>{/if}
        <div class="small muted" role="status">
          {#if l.syncing}
            {t('forge.reading')}
          {:else}
            {l.last_sync_at
              ? t('forge.lastSync', { when: fmtRelative(Date.parse(l.last_sync_at), clock.now) })
              : t('forge.neverSynced')}
            {#if l.stats}· {t('forge.stats', { repos: l.stats.repos, mine: l.stats.mine, added: l.stats.added })}{/if}
          {/if}
        </div>
        {#if l.stats?.erased}
          <div class="small erased">🕳️ {t('erased.forge', { n: l.stats.erased })}</div>
        {/if}
        {#if editing === l.id}
          <label class="field">
            <span>{t('forge.emails')}</span>
            <textarea rows="3" class="mono" bind:value={editEmails} spellcheck="false"></textarea>
          </label>
          <div class="row end">
            <button
              type="button"
              class="btn small primary"
              disabled={busy || !editEmails.trim()}
              onclick={() => saveEmails(l)}
            >
              {t('forge.saveEmails')}
            </button>
          </div>
        {/if}
        {#if looking === l.id}
          <SourceLookForm
            name={chosenLook(`forge:${l.account_id}`)?.name ?? null}
            icon={chosenLook(`forge:${l.account_id}`)?.icon ?? null}
            defaultName={forgeDefaultName(l, kindLabel(l.kind))}
            defaultIcon={FORGE_ICONS[l.kind]}
            onsave={(n, i) => saveLook(l, n, i)}
            oncancel={() => (looking = null)}
          />
        {/if}
        <div class="row">
          <button type="button" class="btn small" disabled={busy || l.syncing} onclick={() => syncLink(l)}>
            {t('forge.syncNow')}
          </button>
          <button type="button" class="btn small" aria-expanded={editing === l.id} onclick={() => openEmails(l)}>
            ✉️ {t('forge.editEmails')}
          </button>
          <button
            type="button"
            class="btn small"
            aria-expanded={looking === l.id}
            onclick={() => (looking = looking === l.id ? null : l.id)}
          >
            🎨 {t('look.edit')}
          </button>
          <button type="button" class="btn small" disabled={busy || l.syncing} onclick={() => reimport(l)}>
            ♻️ {t('reimport.button')}
          </button>
          <button type="button" class="btn small danger" disabled={busy} onclick={() => unlink(l)}>
            {t('forge.unlink')}
          </button>
        </div>
      </div>
    {/each}

    {#if !adding}
      <button type="button" class="btn small" onclick={() => (adding = true)}>＋ {t('forge.another')}</button>
    {:else if newAccount || !free.length}
      <p class="small muted">{t(accounts.length ? 'forge.newAccountHelp' : 'forge.firstAccountHelp')}</p>
      <ForgeAccountForm oncreated={created} oncancel={free.length ? () => (newAccount = false) : undefined} />
    {:else}
      <div class="field">
        <span>{t('forge.pickAccount')}</span>
        <div class="segmented" role="group" aria-label={t('forge.pickAccount')}>
          {#each free as a (a.id)}
            <button type="button" aria-pressed={accountId === a.id} onclick={() => choose(a)}>
              {FORGE_ICONS[a.kind]}
              {nameOf(a)}
            </button>
          {/each}
          <button type="button" onclick={() => (newAccount = true)}>＋ {t('forge.newAccount')}</button>
        </div>
      </div>

      {#if accountId}
        <div class="field">
          <span>{t('forge.emails')}</span>
          <span class="small muted">{t('forge.emailsHelp')}</span>
          {#each emails as e (e.email)}
            <label class="check small">
              <input type="checkbox" bind:checked={e.on} /> <span class="mono">{e.email}</span>
            </label>
          {/each}
          <div class="row">
            <input
              type="email"
              class="grow"
              bind:value={extra}
              placeholder="toi@example.org"
              aria-label={t('forge.addEmail')}
              onkeydown={(ev) => ev.key === 'Enter' && (ev.preventDefault(), addEmail())}
            />
            <button type="button" class="btn small" disabled={!extra.includes('@')} onclick={addEmail}>
              ＋ {t('forge.addEmail')}
            </button>
          </div>
        </div>
        <div class="field">
          <span>{t('forge.history')}</span>
          <div class="segmented" role="group">
            {#each ['all', 'since', 'now'] as const as h (h)}
              <button type="button" aria-pressed={history === h} onclick={() => (history = h)}>
                {t(`forge.history.${h}`)}
              </button>
            {/each}
          </div>
          {#if history === 'since'}
            <input type="date" bind:value={sinceDay} aria-label={t('forge.history.since')} />
          {/if}
        </div>
        <p class="small muted">{t('forge.notePreview')}</p>
        {#if busy}<p class="small muted" role="status">⏳ {t('forge.linking')}</p>{/if}
        {#if error}<p class="banner warn small" role="alert">{error}</p>{/if}
        <div class="row end">
          <button
            type="button"
            class="btn primary"
            disabled={busy || !chosen.length || (history === 'since' && !dayStart(sinceDay))}
            onclick={link}
          >
            {t('forge.link')}
          </button>
        </div>
      {/if}
    {/if}
  {/if}
</div>

<style>
  .forges {
    display: grid;
    gap: 12px;
  }
  .intro {
    margin: 0;
  }
  .account {
    display: grid;
    gap: 6px;
    background: var(--surface-2);
    border-radius: var(--radius-sm);
    padding: 12px 14px;
  }
  .icon {
    margin-right: 4px;
  }
  .pill {
    display: inline-block;
    padding: 0 8px;
    border-radius: 999px;
    background: color-mix(in srgb, #30a46c 15%, var(--surface));
    color: #18794e;
    font-size: 0.75rem;
    font-weight: 700;
  }
  .mono {
    font-family: ui-monospace, monospace;
    font-size: 0.9rem;
  }
  .field {
    margin-bottom: 0;
    display: grid;
    gap: 6px;
  }
  .erased {
    color: var(--muted, inherit);
  }
  .check {
    display: flex;
    align-items: center;
    gap: 8px;
    overflow-wrap: anywhere;
  }
  .check input {
    width: 20px;
    height: 20px;
    accent-color: var(--accent);
    flex: none;
  }
  .banner {
    margin: 0;
  }
  .end {
    justify-content: flex-end;
  }
  .row {
    flex-wrap: wrap;
  }
  p {
    margin: 0;
  }
</style>

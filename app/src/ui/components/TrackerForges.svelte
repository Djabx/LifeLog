<script lang="ts">
  import { fmtDate, fmtRelative, t } from '../../lib/i18n/index.svelte';
  import { clock, toast } from '../../lib/state.svelte';
  import { api, syncNow } from '../../lib/sync/client';
  import { sync } from '../../lib/sync/sync.svelte';
  import type { Tracker } from '../../lib/types';
  import {
    dayStart,
    defaultInstance,
    FORGE_ICONS,
    FORGE_KINDS,
    forgeName,
    host,
    normalizeInstance,
    startOfYear,
    tokenPage,
    trackerForges,
    type ForgeAccount,
    type ForgeCheck,
    type ForgeKind,
  } from '../../lib/forges';

  /**
   * Forge accounts (GitHub, GitLab, Forgejo) linked to one tracker (server mode): the server
   * reads them with a read-only token and turns each of the user's commits into an entry.
   */
  let { tracker, onnames, onlinked }: { tracker: Tracker; onnames?: (names: string[]) => void; onlinked?: () => void } = $props();

  const server = $derived(sync.mode === 'server' && !!sync.user);
  let accounts = $state<ForgeAccount[]>([]);
  let adding = $state(true);
  let busy = $state(false);
  let error = $state('');
  let doing = $state('');

  let kind = $state<ForgeKind>('github');
  let instance = $state(defaultInstance('github'));
  let token = $state('');
  let checked = $state<ForgeCheck | null>(null);
  let emails = $state<{ email: string; on: boolean }[]>([]);
  let extra = $state('');
  let history = $state<'all' | 'since' | 'now'>('since');
  // svelte-ignore state_referenced_locally
  let sinceDay = $state(startOfYear(clock.now));
  /** The account whose addresses are being changed. */
  let editing = $state<string | null>(null);
  let editEmails = $state('');

  const kindLabel = (k: ForgeKind) => t(`forge.kind.${k}`);
  const nameOf = (a: ForgeAccount) => forgeName(a, kindLabel(a.kind));

  let poll: ReturnType<typeof setTimeout> | undefined;
  async function load() {
    clearTimeout(poll);
    try {
      const all = (await api<{ forges: ForgeAccount[] }>('/api/v1/forges')).forges;
      const mine = trackerForges(all, tracker.id);
      // A reading just ended: its entries are on the server, bring them here.
      if (accounts.some((a) => a.syncing && mine.find((b) => b.id === a.id && !b.syncing))) void syncNow();
      accounts = mine;
      if (!accounts.length) adding = true;
      onnames?.(accounts.map(nameOf));
      // A first reading can take a few minutes: follow it.
      if (accounts.some((a) => a.syncing)) poll = setTimeout(() => void load(), 3000);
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

  function pickKind(k: ForgeKind) {
    kind = k;
    instance = defaultInstance(k);
    reset();
  }

  function reset() {
    checked = null;
    error = '';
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
      doing = '';
    }
  }

  const tokenUrl = $derived(tokenPage(kind, instance));
  const body = () => ({ kind, url: normalizeInstance(instance), token: token.trim() });

  const check = () =>
    run(async () => {
      doing = t('forge.checking');
      checked = await api<ForgeCheck>('/api/v1/forges/check', { method: 'POST', json: body() });
      emails = checked.emails.map((email) => ({ email, on: true }));
    });

  function addEmail() {
    const e = extra.trim().toLowerCase();
    if (e.includes('@') && !emails.some((x) => x.email === e)) emails = [...emails, { email: e, on: true }];
    extra = '';
  }

  const chosen = $derived(emails.filter((e) => e.on).map((e) => e.email));

  const link = () =>
    run(async () => {
      doing = t('forge.linking');
      // The server only knows trackers it has received.
      await syncNow();
      const since = history === 'all' ? null : history === 'now' ? new Date().toISOString() : dayStart(sinceDay);
      const r = await api<{ forge: ForgeAccount }>('/api/v1/forges', {
        method: 'POST',
        json: { tracker_id: tracker.id, ...body(), emails: chosen, since },
      });
      toast(t('forge.linkedToast', { name: nameOf(r.forge) }), { icon: FORGE_ICONS[r.forge.kind] });
      token = '';
      checked = null;
      emails = [];
      adding = false;
      onlinked?.();
      await load();
    });

  const syncAccount = (a: ForgeAccount) =>
    run(async () => {
      await api(`/api/v1/forges/${a.id}/sync`, { method: 'POST' });
      await load();
    });

  function openEmails(a: ForgeAccount) {
    editing = editing === a.id ? null : a.id;
    editEmails = a.emails.join('\n');
  }

  const saveEmails = (a: ForgeAccount) =>
    run(async () => {
      const list = editEmails.split(/[\s,;]+/).filter(Boolean);
      await api(`/api/v1/forges/${a.id}`, { method: 'PATCH', json: { emails: list } });
      editing = null;
      await load();
    });

  const unlink = (a: ForgeAccount) =>
    run(async () => {
      if (!confirm(t('forge.unlinkConfirm', { name: nameOf(a) }))) return;
      await api(`/api/v1/forges/${a.id}`, { method: 'DELETE' });
      toast(t('forge.unlinked'));
      await load();
    });
</script>

<div class="forges">
  <p class="small muted intro">{t('forge.intro')}</p>

  {#if !server}
    <p class="banner small">{t('forge.needServer')}</p>
  {:else}
    {#each accounts as a (a.id)}
      <div class="account">
        <div class="head">
          <span class="icon" aria-hidden="true">{FORGE_ICONS[a.kind]}</span>
          <b>{nameOf(a)}</b> <span class="pill">{kindLabel(a.kind)}</span>
        </div>
        <div class="small muted">{a.since ? t('forge.sinceDate', { date: fmtDate(a.since) }) : t('forge.allHistory')} · {a.emails.join(', ')}</div>
        {#if a.last_error}<div class="banner warn small">{a.last_error}</div>{/if}
        <div class="small muted" role="status">
          {#if a.syncing}
            {t('forge.reading')}
          {:else}
            {a.last_sync_at ? t('forge.lastSync', { when: fmtRelative(Date.parse(a.last_sync_at), clock.now) }) : t('forge.neverSynced')}
            {#if a.stats}· {t('forge.stats', { repos: a.stats.repos, mine: a.stats.mine, added: a.stats.added })}{/if}
          {/if}
        </div>
        {#if editing === a.id}
          <label class="field">
            <span>{t('forge.emails')}</span>
            <textarea rows="3" class="mono" bind:value={editEmails} spellcheck="false"></textarea>
          </label>
          <div class="row end"><button type="button" class="btn small primary" disabled={busy || !editEmails.trim()} onclick={() => saveEmails(a)}>{t('forge.saveEmails')}</button></div>
        {/if}
        <div class="row">
          <button type="button" class="btn small" disabled={busy || a.syncing} onclick={() => syncAccount(a)}>{t('forge.syncNow')}</button>
          <button type="button" class="btn small" aria-expanded={editing === a.id} onclick={() => openEmails(a)}>✉️ {t('forge.editEmails')}</button>
          <button type="button" class="btn small danger" disabled={busy} onclick={() => unlink(a)}>{t('forge.unlink')}</button>
        </div>
      </div>
    {/each}

    {#if !adding}
      <button type="button" class="btn small" onclick={() => (adding = true)}>＋ {t('forge.another')}</button>
    {:else}
      <div class="segmented" role="group">
        {#each FORGE_KINDS as k (k)}
          <button type="button" aria-pressed={kind === k} onclick={() => pickKind(k)}>{FORGE_ICONS[k]} {kindLabel(k)}</button>
        {/each}
      </div>
      <label class="field">
        <span>{t('forge.instance')}</span>
        <input type="text" class="mono" bind:value={instance} oninput={reset} placeholder={kind === 'forgejo' ? 'git.example.org' : defaultInstance(kind)} autocomplete="off" spellcheck="false" />
      </label>
      <label class="field">
        <span>{t('forge.token')}</span>
        <input type="password" class="mono" bind:value={token} oninput={reset} autocomplete="off" spellcheck="false" />
      </label>
      {#if tokenUrl}
        <p class="small"><a href={tokenUrl} target="_blank" rel="noreferrer">{t('forge.tokenLink', { host: host(normalizeInstance(instance || defaultInstance(kind))) })}</a></p>
      {/if}
      <p class="small muted">{t(`forge.tokenHelp.${kind}`)}</p>
      <p class="banner warn small">{t('forge.privacy')}</p>

      {#if checked}
        <div class="banner small">{t('forge.found', { login: checked.login, repos: checked.repos })}</div>
        <div class="field">
          <span>{t('forge.emails')}</span>
          <span class="small muted">{t('forge.emailsHelp')}</span>
          {#each emails as e (e.email)}
            <label class="check small"><input type="checkbox" bind:checked={e.on} /> <span class="mono">{e.email}</span></label>
          {/each}
          <div class="row">
            <input type="email" class="grow" bind:value={extra} placeholder="toi@example.org" aria-label={t('forge.addEmail')} onkeydown={(ev) => ev.key === 'Enter' && (ev.preventDefault(), addEmail())} />
            <button type="button" class="btn small" disabled={!extra.includes('@')} onclick={addEmail}>＋ {t('forge.addEmail')}</button>
          </div>
        </div>
        <div class="field">
          <span>{t('forge.history')}</span>
          <div class="segmented" role="group">
            {#each ['all', 'since', 'now'] as const as h (h)}
              <button type="button" aria-pressed={history === h} onclick={() => (history = h)}>{t(`forge.history.${h}`)}</button>
            {/each}
          </div>
          {#if history === 'since'}
            <input type="date" bind:value={sinceDay} aria-label={t('forge.history.since')} />
          {/if}
        </div>
        <p class="small muted">{t('forge.notePreview')}</p>
      {/if}

      {#if doing}<p class="small muted doing" role="status">⏳ {doing}</p>{/if}
      {#if error}<p class="banner warn small" role="alert">{error}</p>{/if}

      <div class="row end">
        {#if checked}
          <button type="button" class="btn primary" disabled={busy || !chosen.length || (history === 'since' && !dayStart(sinceDay))} onclick={link}>{t('forge.link')}</button>
        {:else}
          <button type="button" class="btn primary" disabled={busy || !token.trim() || (kind === 'forgejo' && !instance.trim())} onclick={check}>{t('forge.check')}</button>
        {/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  .forges { display: grid; gap: 12px; }
  .intro { margin: 0; }
  .account { display: grid; gap: 6px; background: var(--surface-2); border-radius: var(--radius-sm); padding: 12px 14px; }
  .icon { margin-right: 4px; }
  .pill { display: inline-block; padding: 0 8px; border-radius: 999px; background: color-mix(in srgb, #30a46c 15%, var(--surface)); color: #18794e; font-size: 0.75rem; font-weight: 700; }
  .mono { font-family: ui-monospace, monospace; font-size: 0.9rem; }
  .field { margin-bottom: 0; display: grid; gap: 6px; }
  .check { display: flex; align-items: center; gap: 8px; overflow-wrap: anywhere; }
  .check input { width: 20px; height: 20px; accent-color: var(--accent); flex: none; }
  .banner { margin: 0; }
  .end { justify-content: flex-end; }
  .doing { margin: 0; }
  .row { flex-wrap: wrap; }
</style>

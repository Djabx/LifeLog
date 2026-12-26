<script lang="ts">
  import { confirmAction } from '../../lib/confirm.svelte';
  import { sync } from '../../lib/sync/sync.svelte';
  import { api, loadMe, logout, passkeyRegister, syncNow } from '../../lib/sync/client';
  import { supported } from '../../lib/sync/webauthn';
  import { fmtDateTime, fmtRelative, t } from '../../lib/i18n/index.svelte';
  import { app, clock, toast } from '../../lib/state.svelte';
  import SignIn from './SignIn.svelte';
  import { go } from '../../lib/router.svelte';
  import { formatKey, hookHealth, type OutHook } from '../../lib/outhooks';
  import ExternalAccounts from './ExternalAccounts.svelte';
  import Fold from './Fold.svelte';
  import { createFolds } from '../../lib/folds.svelte';

  interface TokenInfo {
    id: string;
    name: string;
    scope: 'webhook' | 'events:write' | 'export:read';
    tile_id: string | null;
    created_at: string;
    last_used_at: string | null;
  }

  /** One group open at a time, the accounts first: that is what people come here for. */
  const folds = createFolds('accounts');
  const fold = folds.fold;
  let busy = $state(false);
  let tokens = $state<TokenInfo[]>([]);
  let newName = $state('');
  let newScope = $state<TokenInfo['scope']>('events:write');
  let created = $state<{ secret: string; webhook_url: string | null } | null>(null);
  let outHooks = $state<OutHook[]>([]);

  async function run(fn: () => Promise<unknown>) {
    busy = true;
    try {
      await fn();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/abort|cancel|annul|NotAllowed/i.test(msg)) toast(msg, {}, 6000);
    } finally {
      busy = false;
    }
  }

  async function loadTokens() {
    if (!sync.user) return;
    try {
      tokens = (await api<{ tokens: TokenInfo[] }>('/api/v1/tokens')).tokens;
    } catch {
      /* hors ligne */
    }
    try {
      outHooks = (await api<{ hooks: OutHook[] }>('/api/v1/outhooks')).hooks;
    } catch {
      /* offline, or server without outgoing webhooks */
    }
  }
  $effect(() => {
    if (sync.user) void loadTokens();
  });

  async function createToken(e: SubmitEvent) {
    e.preventDefault();
    await run(async () => {
      await syncNow(); // the tile must exist on the server side
      const r = await api<{ secret: string; webhook_url: string | null }>('/api/v1/tokens', {
        method: 'POST',
        json: { name: newName, scope: newScope, tile_id: null },
      });
      created = r;
      newName = '';
      await loadTokens();
    });
  }

  async function revoke(id: string) {
    if (!(await confirmAction(t('common.confirmDelete'), t('common.delete')))) return;
    await run(async () => {
      await api(`/api/v1/tokens/${id}`, { method: 'DELETE' });
      await loadTokens();
    });
  }

  async function removeIdentity(id: string) {
    if (!(await confirmAction(t('common.confirmDelete'), t('common.delete')))) return;
    await run(async () => {
      await api(`/api/v1/identities/${id}`, { method: 'DELETE' });
      await loadMe();
    });
  }

  const tileName = (id: string | null) => app.tiles.find((x) => x.id === id)?.name ?? id ?? '';
  const scopeLabel = (s: TokenInfo['scope']) =>
    t(
      s === 'webhook'
        ? 'sync.token.scope.webhook'
        : s === 'export:read'
          ? 'sync.token.scope.export'
          : 'sync.token.scope.events',
    );
  const linked = $derived(new Set(sync.identities.filter((i) => i.kind === 'oidc').map((i) => i.provider)));
  /** Account name, otherwise the e-mail of a sign-in method. */
  const signedInName = $derived(sync.user?.display_name || sync.identities.find((i) => i.label)?.label || null);
  const sessionSummary = $derived(
    sync.mode === 'solo'
      ? t('settings.sum.solo')
      : !sync.user
        ? t('settings.sum.signedOut')
        : (signedInName ?? t('sync.signedIn')),
  );
</script>

<Fold
  id="session"
  icon="👤"
  color="#8e4ec6"
  title={t('sync.group.session')}
  summary={sessionSummary}
  warn={sync.mode === 'server' && !sync.user}
  {...fold('session')}
>
  {#if sync.mode === 'solo'}
    <p class="card small muted" style="margin:0">{t('sync.solo')}</p>
  {:else if !sync.user}
    <SignIn />
  {:else}
    <div class="card stack">
      <div class="row">
        <strong class="grow">{signedInName ? t('sync.signedInAs', { name: signedInName }) : t('sync.signedIn')}</strong>
        <button class="btn small" disabled={busy} onclick={() => run(logout)}>{t('sync.signOut')}</button>
      </div>
      <div class="row">
        <span class="grow small muted">
          {#if sync.status === 'syncing'}{t('sync.syncing')}
          {:else if sync.status === 'error'}<span style="color:var(--bad)">{t('sync.error', { msg: sync.error })}</span>
          {:else if !sync.online}{t('sync.offline')}
          {:else if sync.lastSyncAt}{t('sync.last', {
              when: fmtRelative(Date.parse(sync.lastSyncAt), clock.now),
            })}{#if sync.skippedFiles}&nbsp;·&nbsp;<span style="color:var(--warn, #b45309)">
                {t('sync.skippedFiles', { n: sync.skippedFiles })}
              </span>{/if}
          {:else}{t('sync.never')}{/if}
        </span>
        <button class="btn small" disabled={sync.status === 'syncing'} onclick={() => syncNow()}>
          {t('sync.now')}
        </button>
      </div>
    </div>
  {/if}
</Fold>

{#if sync.mode === 'server' && sync.user}
  <Fold
    id="login"
    icon="🔑"
    color="#0090ff"
    title={t('sync.group.login')}
    summary={t('sync.group.login.sum', { n: sync.identities.length })}
    {...fold('login')}
  >
    <h3 style="margin-top:0">{t('sync.passkeys')}</h3>
    <ul class="list card" style="padding:0 16px">
      {#each sync.identities as i (i.id)}
        <li class="row" style="padding:8px 0">
          <span class="grow">
            {i.kind === 'passkey' ? '🔑' : '🌐'}
            {i.kind === 'passkey'
              ? (i.label ?? 'Passkey')
              : `${sync.health?.auth.oidc.find((p) => p.id === i.provider)?.name ?? i.provider}${i.label ? ` · ${i.label}` : ''}`}
            <span class="small muted">· {fmtDateTime(i.created_at)}</span>
          </span>
          {#if sync.identities.length > 1}
            <button class="btn small danger" disabled={busy} onclick={() => removeIdentity(i.id)}>
              {t('common.delete')}
            </button>
          {/if}
        </li>
      {/each}
    </ul>
    <div class="row" style="margin-top:8px">
      {#if sync.health?.auth.passkey && supported()}
        <button
          class="btn small"
          disabled={busy}
          onclick={() => run(() => passkeyRegister(undefined, navigator.platform || undefined))}
        >
          ＋ {t('sync.addPasskey')}
        </button>
      {/if}
      {#each (sync.health?.auth.oidc ?? []).filter((p) => !linked.has(p.id)) as p (p.id)}
        <a class="btn small" href="/auth/oidc/{p.id}/start">＋ {p.name}</a>
      {/each}
    </div>
  </Fold>
{/if}

<Fold
  id="accounts"
  icon="📥"
  color="#46a758"
  title={t('accounts.title')}
  summary={t('sync.group.accounts.sum')}
  {...fold('accounts')}
>
  <ExternalAccounts />
</Fold>

{#if sync.mode === 'server' && sync.user}
  <Fold
    id="auto"
    icon="⚙️"
    color="#f76b15"
    title={t('sync.group.auto')}
    summary={t('sync.group.auto.sum', { hooks: outHooks.length, tokens: tokens.length })}
    {...fold('auto')}
  >
    <h3>{t('out.overview')}</h3>
    <p class="small muted">{t('out.overview.help')}</p>
    {#if outHooks.length}
      <ul class="list card" style="padding:0 16px">
        {#each outHooks as h (h.id)}
          {const health = $derived(hookHealth(h))}
          <li class="row" style="padding:8px 0">
            <span class="grow">
              <strong>{h.name}</strong> · {t(formatKey(h.format))} · {tileName(h.tile_id)}<br />
              <span class="small muted">{t(`out.health.${health}`)}</span>
            </span>
            <button class="btn small" onclick={() => go(`t/${h.tile_id}/edit?fold=webhook`)}>
              ✏️ {t('out.open')}
            </button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="small muted">{t('out.overview.none')}</p>
    {/if}

    <h3>{t('sync.tokens')}</h3>
    <p class="small muted">{t('sync.tokens.help')} {t('sync.tokens.hooksMoved')}</p>
    {#if tokens.length}
      <ul class="list card" style="padding:0 16px">
        {#each tokens as tk (tk.id)}
          <li class="row" style="padding:8px 0">
            <span class="grow">
              <strong>{tk.name}</strong> · {scopeLabel(tk.scope)}{tk.tile_id ? ` · ${tileName(tk.tile_id)}` : ''}<br />
              <span class="small muted">
                {tk.last_used_at
                  ? t('sync.token.lastUsed', { when: fmtDateTime(tk.last_used_at) })
                  : t('sync.token.neverUsed')}
              </span>
            </span>
            <button class="btn small danger" disabled={busy} onclick={() => revoke(tk.id)}>
              {t('sync.token.revoke')}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if created}
      <div class="banner" style="margin-top:8px">
        <p style="margin-top:0">{t('sync.token.created')}</p>
        <code class="secret">{created.webhook_url ?? created.secret}</code>
        {#if created.webhook_url}
          <p class="small muted">curl -X POST {created.webhook_url}</p>
        {:else}
          <p class="small muted">Authorization: Bearer {created.secret}</p>
        {/if}
        <button class="btn small" onclick={() => (created = null)}>{t('common.close')}</button>
      </div>
    {/if}
    <form class="card stack" style="margin-top:8px" onsubmit={createToken}>
      <strong>{t('sync.token.new')}</strong>
      <input
        type="text"
        bind:value={newName}
        required
        maxlength="80"
        placeholder={t('sync.token.name')}
        aria-label={t('sync.token.name')}
      />
      <select bind:value={newScope} aria-label={t('sync.token.scope')}>
        <option value="events:write">{t('sync.token.scope.events')}</option>
        <option value="export:read">{t('sync.token.scope.export')}</option>
      </select>
      <div><button class="btn primary small" disabled={busy}>{t('sync.token.new')}</button></div>
    </form>
  </Fold>
{/if}

<style>
  .stack {
    display: grid;
    gap: 10px;
  }
  a.btn {
    text-decoration: none;
    color: inherit;
  }
  h3 {
    font-size: 1rem;
    margin: 16px 0 8px;
  }
  .secret {
    display: block;
    word-break: break-all;
    padding: 8px;
    border-radius: 8px;
    background: var(--surface);
    user-select: all;
  }
</style>

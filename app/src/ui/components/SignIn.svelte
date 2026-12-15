<script lang="ts">
  /** Sign-in to a LifeLog server: passkey, OIDC providers, account creation. */
  import { sync } from '../../lib/sync/sync.svelte';
  import { passkeyLogin, passkeyRegister } from '../../lib/sync/client';
  import { supported } from '../../lib/sync/webauthn';
  import { t } from '../../lib/i18n/index.svelte';
  import { toast } from '../../lib/state.svelte';
  import { hashParams } from '../../lib/router.svelte';

  /** Invitation sentence: useless on the sign-in screen, which already has its own. */
  let { intro = true }: { intro?: boolean } = $props();

  let busy = $state(false);
  let displayName = $state('');
  /** What the server sent back after a failed provider sign-in: a code, never text (a link could carry any). */
  const AUTH_ERRORS = {
    'oidc.denied': 'sync.authError.denied',
    'oidc.incomplete': 'sync.authError.incomplete',
    'oidc.expired': 'sync.authError.expired',
    'oidc.other_browser': 'sync.authError.otherBrowser',
    'oidc.no_account': 'sync.authError.noAccount',
  } as const;
  function authErrorKey(code: string | null) {
    if (!code) return null;
    return AUTH_ERRORS[code as keyof typeof AUTH_ERRORS] ?? 'sync.authError.failed';
  }
  let authError = $state(authErrorKey(hashParams().get('auth_error')));

  async function run(fn: () => Promise<unknown>) {
    busy = true;
    authError = null;
    try {
      await fn();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/abort|cancel|annul|NotAllowed/i.test(msg)) toast(msg, {}, 6000);
    } finally {
      busy = false;
    }
  }
</script>

<div class="card stack">
  {#if authError}<p class="banner warn" style="margin:0">{t(authError)}</p>{/if}
  {#if intro}<p style="margin:0">{t('sync.signedOut')}</p>{/if}
  <!-- The identity provider first: it is the normal route on a server that has one. -->
  {#each sync.health?.auth.oidc ?? [] as p (p.id)}
    <a class="btn primary" href="/auth/oidc/{p.id}/start">🔐 {t('sync.signInWith', { name: p.name })}</a>
  {/each}
  {#if sync.health?.auth.passkey && supported()}
    <button
      class="btn"
      class:primary={!sync.health?.auth.oidc.length}
      disabled={busy}
      onclick={() => run(passkeyLogin)}
    >
      🔑 {t('sync.signInPasskey')}
    </button>
  {/if}
  {#if sync.health?.auth.passkey_registration && supported()}
    <hr />
    <div class="row">
      <input
        class="grow"
        type="text"
        bind:value={displayName}
        placeholder={t('form.name')}
        aria-label={t('form.name')}
        style="width:auto"
      />
      <button class="btn" disabled={busy} onclick={() => run(() => passkeyRegister(displayName))}>
        {t('sync.signUpPasskey')}
      </button>
    </div>
  {/if}
</div>

<style>
  .stack {
    display: grid;
    gap: 10px;
  }
  a.btn {
    text-decoration: none;
  }
  a.btn:not(.primary) {
    color: inherit;
  }
  hr {
    border: 0;
    border-top: 1px solid var(--border);
    width: 100%;
    margin: 4px 0;
  }
</style>

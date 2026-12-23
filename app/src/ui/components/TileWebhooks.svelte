<script lang="ts">
  import { confirmAction } from '../../lib/confirm.svelte';
  import { fmtDateTime, t } from '../../lib/i18n/index.svelte';
  import { app, toast } from '../../lib/state.svelte';
  import { api, syncNow } from '../../lib/sync/client';
  import { sync } from '../../lib/sync/sync.svelte';
  import type { Tile } from '../../lib/types';
  import {
    canAddShortcut,
    hookExamples,
    hookUrl,
    SHORTCUT_TEMPLATE,
    tileHooks,
    type HookAction,
    type HookToken,
  } from '../../lib/webhooks';

  /**
   * Webhooks of one tile (server mode): URLs that add an event, or start and end a
   * period, from a shortcut, Home Assistant or a script.
   */
  let { tile, span, onnames }: { tile: Tile; span: boolean; onnames?: (names: string[]) => void } = $props();

  type Hook = HookToken;

  const server = $derived(sync.mode === 'server' && !!sync.user);
  let hooks = $state<Hook[]>([]);
  let name = $state('');
  let busy = $state(false);
  let created = $state<string | null>(null);
  /** What the iOS shortcut does on a span tile. */
  let shortcutAction = $state<HookAction>('toggle');
  const ios = canAddShortcut(navigator);

  async function load() {
    try {
      const all = (await api<{ tokens: Hook[] }>('/api/v1/tokens')).tokens;
      hooks = tileHooks(all, tile.id);
      onnames?.(hooks.map((h) => h.name));
    } catch {
      /* offline */
    }
  }
  $effect(() => {
    if (server) void load();
  });

  async function run(fn: () => Promise<unknown>) {
    busy = true;
    try {
      await fn();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    } finally {
      busy = false;
    }
  }

  const create = () =>
    run(async () => {
      await syncNow(); // the tile must exist on the server
      const r = await api<{ webhook_url: string }>('/api/v1/tokens', {
        method: 'POST',
        json: { name: name.trim() || t('hook.defaultName'), scope: 'webhook', tile_id: tile.id },
      });
      created = r.webhook_url;
      name = '';
      await load();
    });

  const revoke = async (h: Hook) => {
    if (!(await confirmAction(t('hook.revokeConfirm', { name: h.name }), t('common.delete')))) return;
    return run(async () => {
      await api(`/api/v1/tokens/${h.id}`, { method: 'DELETE' });
      await load();
    });
  };

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(t('hook.copied'), { icon: '📋' });
    } catch {
      /* the URL stays selectable */
    }
  }

  const examples = $derived(
    created
      ? hookExamples(
          created,
          span,
          app.fields.filter((f) => f.tile_id === tile.id),
        )
      : [],
  );

  /** Copies the URL the shortcut will ask for, then opens the template in Shortcuts. */
  async function addShortcut() {
    if (!created) return;
    await copy(hookUrl(created, span ? shortcutAction : null));
    location.href = SHORTCUT_TEMPLATE;
  }
</script>

{#if !server}
  <p class="small muted">{t('hook.needServer')}</p>
{:else}
  <p class="small muted">{t(span ? 'hook.help.span' : 'hook.help')}</p>
  {#if hooks.length}
    <ul class="list">
      {#each hooks as h (h.id)}
        <li class="row">
          <span class="grow">
            <strong>{h.name}</strong><br />
            <span class="small muted">
              {h.last_used_at
                ? t('sync.token.lastUsed', { when: fmtDateTime(h.last_used_at) })
                : t('sync.token.neverUsed')}
            </span>
          </span>
          <button type="button" class="btn small danger" disabled={busy} onclick={() => revoke(h)}>
            {t('sync.token.revoke')}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if created}
    <div class="banner">
      <p style="margin-top:0">{t('sync.token.created')}</p>
      <code class="secret">{created}</code>
      <div class="row">
        <button type="button" class="btn small primary" onclick={() => copy(created!)}>📋 {t('hook.copy')}</button>
        <button type="button" class="btn small" onclick={() => (created = null)}>{t('common.close')}</button>
      </div>
      {#if ios}
        <div class="shortcut">
          <strong>{t('hook.shortcut.title')}</strong>
          {#if span}
            <div class="segmented" role="group" aria-label={t('hook.shortcut.title')}>
              {#each ['start', 'stop', 'toggle'] as const as a (a)}
                <button type="button" aria-pressed={shortcutAction === a} onclick={() => (shortcutAction = a)}>
                  {t(`hook.shortcut.${a}`)}
                </button>
              {/each}
            </div>
          {/if}
          <div>
            <button type="button" class="btn small primary" onclick={addShortcut}>➕ {t('hook.shortcut.add')}</button>
          </div>
          <span class="small muted">{t('hook.shortcut.help')}</span>
        </div>
      {/if}
      {#each examples as [label, cmd] (cmd)}
        <p class="small muted ex">{t(label)}<br /><code>{cmd}</code></p>
      {/each}
    </div>
  {/if}
  <div class="row add">
    <input
      type="text"
      class="grow"
      bind:value={name}
      maxlength="80"
      placeholder={t('hook.namePlaceholder')}
      aria-label={t('sync.token.name')}
    />
    <button type="button" class="btn small" disabled={busy} onclick={create}>＋ {t('hook.create')}</button>
  </div>
{/if}

<style>
  .list {
    list-style: none;
    margin: 0 0 8px;
    padding: 0;
  }
  .list li {
    padding: 8px 0;
    border-bottom: 1px solid var(--border, rgba(127, 127, 127, 0.2));
  }
  .banner {
    display: grid;
    gap: 8px;
    margin-bottom: 8px;
  }
  .secret {
    display: block;
    word-break: break-all;
    padding: 8px;
    border-radius: 8px;
    background: var(--surface);
    user-select: all;
  }
  .ex {
    margin: 0;
  }
  .shortcut {
    display: grid;
    gap: 8px;
    padding: 10px;
    border-radius: 12px;
    background: var(--surface);
  }
  .ex code {
    word-break: break-all;
    user-select: all;
  }
  .add input {
    min-width: 0;
  }
</style>

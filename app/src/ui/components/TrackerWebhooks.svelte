<script lang="ts">
  import { fmtDateTime, t } from '../../lib/i18n/index.svelte';
  import { toast } from '../../lib/state.svelte';
  import { api, syncNow } from '../../lib/sync/client';
  import { sync } from '../../lib/sync/sync.svelte';
  import type { Tracker } from '../../lib/types';

  /**
   * Webhooks of one tracker (server mode): URLs that add an event, or start and end a
   * period, from a shortcut, Home Assistant or a script.
   */
  let { tracker, span, onnames }: { tracker: Tracker; span: boolean; onnames?: (names: string[]) => void } = $props();

  interface Hook {
    id: string;
    name: string;
    scope: string;
    tracker_id: string | null;
    last_used_at: string | null;
  }

  const server = $derived(sync.mode === 'server' && !!sync.user);
  let hooks = $state<Hook[]>([]);
  let name = $state('');
  let busy = $state(false);
  let created = $state<string | null>(null);

  async function load() {
    try {
      const all = (await api<{ tokens: Hook[] }>('/api/v1/tokens')).tokens;
      hooks = all.filter((h) => h.scope === 'webhook' && h.tracker_id === tracker.id);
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
      await syncNow(); // the tracker must exist on the server
      const r = await api<{ webhook_url: string }>('/api/v1/tokens', {
        method: 'POST',
        json: { name: name.trim() || t('hook.defaultName'), scope: 'webhook', tracker_id: tracker.id },
      });
      created = r.webhook_url;
      name = '';
      await load();
    });

  const revoke = (h: Hook) => {
    if (!confirm(t('hook.revokeConfirm', { name: h.name }))) return;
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
      ? span
        ? [
            [t('hook.ex.start'), `curl -X POST "${created}?action=start"`],
            [t('hook.ex.stop'), `curl -X POST "${created}?action=stop"`],
            [t('hook.ex.toggle'), `curl -X POST "${created}?action=toggle"`],
          ]
        : [
            [t('hook.ex.now'), `curl -X POST ${created}`],
            [t('hook.ex.note'), `curl -X POST ${created} -H "Content-Type: application/json" -d '{"note": "…"}'`],
          ]
      : [],
  );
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
            <span class="small muted">{h.last_used_at ? t('sync.token.lastUsed', { when: fmtDateTime(h.last_used_at) }) : t('sync.token.neverUsed')}</span>
          </span>
          <button type="button" class="btn small danger" disabled={busy} onclick={() => revoke(h)}>{t('sync.token.revoke')}</button>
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
      {#each examples as [label, cmd] (cmd)}
        <p class="small muted ex">{label}<br /><code>{cmd}</code></p>
      {/each}
    </div>
  {/if}
  <div class="row add">
    <input type="text" class="grow" bind:value={name} maxlength="80" placeholder={t('hook.namePlaceholder')} aria-label={t('sync.token.name')} />
    <button type="button" class="btn small" disabled={busy} onclick={create}>＋ {t('hook.create')}</button>
  </div>
{/if}

<style>
  .list { list-style: none; margin: 0 0 8px; padding: 0; }
  .list li { padding: 8px 0; border-bottom: 1px solid var(--border, rgba(127, 127, 127, 0.2)); }
  .banner { display: grid; gap: 8px; margin-bottom: 8px; }
  .secret { display: block; word-break: break-all; padding: 8px; border-radius: 8px; background: var(--surface); user-select: all; }
  .ex { margin: 0; }
  .ex code { word-break: break-all; user-select: all; }
  .add input { min-width: 0; }
</style>

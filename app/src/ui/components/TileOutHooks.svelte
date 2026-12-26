<script lang="ts">
  import { confirmAction } from '../../lib/confirm.svelte';
  import { fmtDateTime, i18n, t } from '../../lib/i18n/index.svelte';
  import { toast } from '../../lib/state.svelte';
  import { api, syncNow } from '../../lib/sync/client';
  import { sync } from '../../lib/sync/sync.svelte';
  import type { Tile } from '../../lib/types';
  import {
    defaultEvents,
    delivered,
    eventKey,
    eventsFor,
    formatKey,
    guessFormat,
    hookHealth,
    OUT_FORMATS,
    shortUrl,
    tileOutHooks,
    validUrl,
    type Delivery,
    type OutEvent,
    type OutFormat,
    type OutHook,
  } from '../../lib/outhooks';

  /**
   * Outgoing webhooks of one tile (server mode): on each entry, the server calls an
   * address (n8n, Home Assistant, Discord, ntfy…), signs the call and retries on failure.
   */
  let { tile, span, onnames }: { tile: Tile; span: boolean; onnames?: (names: string[]) => void } = $props();

  const server = $derived(sync.mode === 'server' && !!sync.user);
  let hooks = $state<OutHook[]>([]);
  let busy = $state(false);
  /** Signing secret of the webhook just created, shown once. */
  let secret = $state<string | null>(null);
  /** The form: null closed, 'new' to add, or the id of the webhook being edited. */
  let editing = $state<string | null>(null);
  let name = $state('');
  let url = $state('');
  let format = $state<OutFormat>('json');
  let events = $state<OutEvent[]>([]);
  let includeNote = $state(false);
  /** What the webhook being set up would send, as the server builds it. */
  let preview = $state<string | null>(null);
  /** Delivery log, per open webhook. */
  let logs = $state<Record<string, Delivery[]>>({});

  async function load() {
    try {
      const all = (await api<{ hooks: OutHook[] }>('/api/v1/outhooks')).hooks;
      hooks = tileOutHooks(all, tile.id);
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

  $effect(() => {
    preview = null;
    if (!editing || !events.length) return;
    const json = { tile_id: tile.id, format, events: [...events], include_note: includeNote, lang: i18n.lang };
    let stale = false;
    void (async () => {
      try {
        await syncNow(); // the tile and its measures must be on the server
        const r = await api<{ preview: string }>('/api/v1/outhooks/preview', { method: 'POST', json });
        if (!stale) preview = r.preview;
      } catch {
        /* offline: no example */
      }
    })();
    return () => (stale = true);
  });

  function openForm(h: OutHook | null) {
    editing = h?.id ?? 'new';
    name = h?.name ?? '';
    url = h?.url ?? '';
    format = h?.format ?? 'json';
    events = h ? [...h.events] : defaultEvents(span);
    includeNote = h?.include_note ?? false;
  }

  /** Pasting a Discord, Slack or ntfy address picks its format. */
  function onUrl() {
    const g = guessFormat(url);
    if (g) format = g;
  }

  function toggleEvent(e: OutEvent) {
    events = events.includes(e) ? events.filter((x) => x !== e) : [...events, e];
  }

  /** The webhook being edited, if any. */
  const current = $derived(hooks.find((h) => h.id === editing) ?? null);
  const canSave = $derived(validUrl(url.trim()) && events.length > 0);

  const save = () =>
    run(async () => {
      // The language of the readable messages (Discord, Slack, ntfy) is the app's.
      const json = {
        name: name.trim() || t('out.defaultName'),
        url: url.trim(),
        format,
        events,
        include_note: includeNote,
        tile_id: tile.id,
        lang: i18n.lang,
      };
      if (editing === 'new') await syncNow(); // the tile must exist on the server
      const r = await api<{ secret: string | null }>(
        editing === 'new' ? '/api/v1/outhooks' : `/api/v1/outhooks/${editing}`,
        {
          method: editing === 'new' ? 'POST' : 'PATCH',
          json,
        },
      );
      // Signed JSON: its secret is shown once, when it is made.
      secret = r.secret ?? null;
      editing = null;
      await load();
    });

  const setEnabled = (h: OutHook, enabled: boolean) =>
    run(async () => {
      await api(`/api/v1/outhooks/${h.id}`, { method: 'PATCH', json: { enabled } });
      editing = null;
      await load();
    });

  const test = (h: OutHook) =>
    run(async () => {
      const d = await api<Delivery>(`/api/v1/outhooks/${h.id}/test`, { method: 'POST' });
      if (delivered(d.status)) toast(t('out.test.ok', { status: d.status! }), { icon: '✅' });
      else toast(t('out.test.failed', { why: d.status ? String(d.status) : (d.error ?? '') }), { icon: '⚠️' }, 6000);
      if (logs[h.id]) await showLog(h, true);
      await load();
    });

  async function showLog(h: OutHook, refresh = false) {
    if (logs[h.id] && !refresh) {
      delete logs[h.id];
      return;
    }
    try {
      logs[h.id] = (await api<{ deliveries: Delivery[] }>(`/api/v1/outhooks/${h.id}/deliveries`)).deliveries;
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    }
  }

  const remove = async (h: OutHook) => {
    if (!(await confirmAction(t('out.removeConfirm', { name: h.name }), t('common.delete')))) return;
    return run(async () => {
      await api(`/api/v1/outhooks/${h.id}`, { method: 'DELETE' });
      editing = null;
      await load();
    });
  };

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(t('out.secret.copied'), { icon: '📋' });
    } catch {
      /* the secret stays selectable */
    }
  }

  function statusLine(h: OutHook): string {
    switch (hookHealth(h)) {
      case 'new':
        return t('out.status.new');
      case 'ok':
        return t('out.status.ok', { when: fmtDateTime(h.last_attempt_at!), status: h.last_status ?? '' });
      case 'retrying':
        return t('out.status.retrying', {
          since: fmtDateTime(h.failing_since!),
          next: h.next_retry_at ? fmtDateTime(h.next_retry_at) : '…',
        });
      case 'off':
        return t('out.status.off', { since: fmtDateTime(h.failing_since!) });
      case 'paused':
        return t('out.status.paused');
    }
  }
  const healthIcon = { new: '🆕', ok: '✅', retrying: '⚠️', off: '⛔', paused: '⏸️' } as const;
</script>

{#if server}
  <p class="small muted">{t('out.help')}</p>

  {#each hooks as h (h.id)}
    {const health = $derived(hookHealth(h))}
    <div class={['hook', { bad: health === 'retrying' || health === 'off' }]}>
      <div class="row head">
        <strong class="grow">{h.name}</strong>
        <span class="badge">{t(formatKey(h.format))}</span>
      </div>
      <span class="small muted url">{shortUrl(h.url)}</span>
      <span class="small">
        {h.events.map((e) => t(eventKey(e))).join(' · ')}{h.include_note ? ` · ${t('out.withNote')}` : ''}
      </span>
      <span class="small status">{healthIcon[health]} {statusLine(h)}</span>
      <div class="row actions">
        {#if health === 'off' || health === 'paused'}
          <button type="button" class="btn small primary" disabled={busy} onclick={() => setEnabled(h, true)}>
            ▶️ {t('out.enable')}
          </button>
        {:else}
          <button type="button" class="btn small" disabled={busy} onclick={() => test(h)}>{t('out.test')}</button>
        {/if}
        <button type="button" class="btn small" aria-expanded={!!logs[h.id]} onclick={() => showLog(h)}>
          {t('out.log')}
        </button>
        <button type="button" class="btn small" disabled={busy} onclick={() => openForm(h)}>{t('out.edit')}</button>
      </div>
      {#if logs[h.id]}
        {#if logs[h.id].length}
          <ul class="log">
            {#each logs[h.id] as d (d.id)}
              <li class="row small">
                <span>{delivered(d.status) ? '✅' : '❌'}</span>
                <span class="grow">
                  {fmtDateTime(d.at)} · {t(eventKey(d.event))}{d.attempt > 1
                    ? ` · ${t('out.log.attempt', { n: d.attempt })}`
                    : ''}
                </span>
                <span class="muted">{d.status ?? d.error}{d.duration_ms !== null ? ` · ${d.duration_ms} ms` : ''}</span>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="small muted">{t('out.log.empty')}</p>
        {/if}
      {/if}
    </div>
  {/each}

  {#if secret}
    <div class="banner">
      <p style="margin-top:0">{t('out.secret.created')}</p>
      <code class="secret">{secret}</code>
      <span class="small muted">{t('out.secret.help')}</span>
      <div class="row">
        <button type="button" class="btn small primary" onclick={() => copy(secret!)}>📋 {t('out.secret.copy')}</button>
        <button type="button" class="btn small" onclick={() => (secret = null)}>{t('common.close')}</button>
      </div>
    </div>
  {/if}

  {#if editing}
    <div class="form">
      <strong>{t(editing === 'new' ? 'out.new' : 'out.editTitle')}</strong>
      <label class="field">
        <span>{t('out.url')}</span>
        <input type="url" bind:value={url} oninput={onUrl} placeholder="https://" required />
      </label>
      <div class="field">
        <span>{t('out.format')}</span>
        <div class="segmented" role="group" aria-label={t('out.format')}>
          {#each OUT_FORMATS as f (f)}
            <button type="button" aria-pressed={format === f} onclick={() => (format = f)}>{t(formatKey(f))}</button>
          {/each}
        </div>
        <span class="small muted" style="font-weight:400">{t(`out.format.${format}.help`)}</span>
      </div>
      <fieldset class="field">
        <legend>{t('out.events')}</legend>
        {#each eventsFor(span) as e (e)}
          <label class="check">
            <input type="checkbox" checked={events.includes(e)} onchange={() => toggleEvent(e)} />
            {t(eventKey(e))}
          </label>
        {/each}
      </fieldset>
      <label class="check"><input type="checkbox" bind:checked={includeNote} /> {t('out.note')}</label>
      <span class="small muted">{t('out.note.help')}</span>
      {#if preview}
        <div class="field">
          <span>{t('out.preview')}</span>
          <pre class="preview">{preview}</pre>
        </div>
      {/if}
      <label class="field">
        <span>{t('out.name')}</span>
        <input type="text" bind:value={name} maxlength="80" placeholder={t('hook.namePlaceholder')} />
      </label>
      <div class="row">
        <button type="button" class="btn small primary" disabled={busy || !canSave} onclick={save}>
          {t(editing === 'new' ? 'out.add' : 'common.save')}
        </button>
        <button type="button" class="btn small" onclick={() => (editing = null)}>{t('common.cancel')}</button>
      </div>
      {#if current}
        <div class="row more">
          {#if current.enabled}
            <button type="button" class="btn small" disabled={busy} onclick={() => setEnabled(current!, false)}>
              ⏸️ {t('out.pause')}
            </button>
          {/if}
          <button type="button" class="btn small danger" disabled={busy} onclick={() => remove(current!)}>
            🗑️ {t('out.remove')}
          </button>
        </div>
      {/if}
    </div>
  {:else}
    <div><button type="button" class="btn small" onclick={() => openForm(null)}>＋ {t('out.new')}</button></div>
  {/if}
{/if}

<style>
  .hook {
    display: grid;
    gap: 4px;
    padding: 10px 12px;
    margin-bottom: 8px;
    border-radius: 12px;
    background: var(--surface);
  }
  .hook.bad {
    box-shadow: inset 3px 0 0 #e5484d;
  }
  .head {
    align-items: center;
  }
  .badge {
    font-size: 0.75rem;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--bg, rgba(127, 127, 127, 0.15));
    border: 1px solid var(--border, rgba(127, 127, 127, 0.3));
  }
  .url {
    word-break: break-all;
  }
  .preview {
    margin: 0;
    padding: 8px;
    border-radius: 8px;
    background: var(--bg, rgba(127, 127, 127, 0.12));
    font-size: 0.8rem;
    font-weight: 400;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: all;
  }
  .actions {
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 4px;
  }
  .log {
    list-style: none;
    margin: 4px 0 0;
    padding: 0;
  }
  .log li {
    padding: 4px 0;
    border-top: 1px solid var(--border, rgba(127, 127, 127, 0.2));
    gap: 8px;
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
  .form {
    display: grid;
    gap: 10px;
    padding: 12px;
    border-radius: 12px;
    background: var(--surface);
  }
  .field {
    display: grid;
    gap: 6px;
  }
  fieldset {
    border: 0;
    margin: 0;
    padding: 0;
  }
  legend {
    padding: 0;
    margin-bottom: 6px;
    font-weight: 600;
    font-size: 0.95rem;
  }
  .more {
    gap: 6px;
    padding-top: 10px;
    border-top: 1px solid var(--border, rgba(127, 127, 127, 0.2));
  }
  .check {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  input[type='url'],
  input[type='text'] {
    min-width: 0;
  }
</style>

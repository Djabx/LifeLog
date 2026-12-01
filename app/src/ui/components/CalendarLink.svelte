<script lang="ts">
  import { db } from '../../lib/db/client';
  import { fmtDate, fmtDateTime, fmtRelative, t } from '../../lib/i18n/index.svelte';
  import { calendarItems, parseIcs, type Calendar } from '../../lib/io/ics';
  import { clock, toast } from '../../lib/state.svelte';
  import { api, syncNow } from '../../lib/sync/client';
  import { sync } from '../../lib/sync/sync.svelte';
  import type { Tracker } from '../../lib/types';

  /**
   * Calendars that feed a tracker: a public link or a CalDAV account read by the server
   * (server mode), or an .ics file imported on this device (always).
   */
  let { tracker, onfeeds, onlinked }: { tracker: Tracker; onfeeds?: (names: string[]) => void; onlinked?: () => void } = $props();

  interface Feed {
    id: string;
    tracker_id: string;
    kind: 'link' | 'caldav';
    name: string;
    hint: string;
    last_sync_at: string | null;
    last_error: string | null;
    stats: { upcoming: number; past: number } | null;
  }
  interface Brief {
    title: string;
    location: string | null;
    start: string;
    end: string | null;
    all_day: boolean;
  }
  interface Preview {
    name: string | null;
    total: number;
    upcoming: number;
    past: number;
    first_at: string | null;
    next: Brief[];
  }
  interface Remote {
    url: string;
    name: string;
    color: string | null;
  }

  const ICLOUD = 'https://caldav.icloud.com/';
  const server = $derived(sync.mode === 'server' && !!sync.user);

  let feeds = $state<Feed[]>([]);
  let source = $state<'link' | 'caldav' | 'file'>('file');
  let adding = $state(true);
  let busy = $state(false);
  let error = $state('');

  let url = $state('');
  let showHelp = $state(false);
  let service = $state<'icloud' | 'other'>('icloud');
  let davServer = $state('');
  let username = $state('');
  let password = $state('');
  let remotes = $state<Remote[] | null>(null);
  let chosen = $state<Remote | null>(null);
  let includePast = $state(true);
  let filter = $state('');
  let preview = $state<Preview | null>(null);
  let file = $state<{ name: string; cal: Calendar } | null>(null);

  $effect(() => {
    if (server) {
      source = 'link';
      void loadFeeds();
    }
  });

  async function loadFeeds() {
    try {
      const r = await api<{ calendars: Feed[] }>('/api/v1/calendars');
      feeds = r.calendars.filter((f) => f.tracker_id === tracker.id);
      adding = feeds.length === 0;
      onfeeds?.(feeds.map((f) => f.name));
    } catch {
      /* offline: the fold still offers a file */
    }
  }

  function reset() {
    preview = null;
    error = '';
  }

  function sourceBody() {
    if (source === 'link') return { kind: 'link', url: url.trim() };
    return {
      kind: 'caldav',
      server: service === 'icloud' ? ICLOUD : davServer.trim(),
      username: username.trim(),
      password: password.trim(),
      calendar: chosen?.url ?? '',
      name: chosen?.name ?? null,
    };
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

  const connect = () =>
    run(async () => {
      remotes = null;
      chosen = null;
      preview = null;
      const r = await api<{ calendars: Remote[] }>('/api/v1/calendars/account', {
        method: 'POST',
        json: { server: service === 'icloud' ? ICLOUD : davServer.trim(), username: username.trim(), password: password.trim() },
      });
      remotes = r.calendars;
      // A single calendar: no choice to make.
      if (r.calendars.length === 1) pick(r.calendars[0]);
    });

  /** What is running, shown under the form (reading a calendar can take a few seconds). */
  let doing = $state('');
  let result = $state<HTMLElement>();

  const check = () =>
    run(async () => {
      doing = t('cal.reading');
      try {
        preview = await api<Preview>('/api/v1/calendars/preview', {
          method: 'POST',
          json: { source: sourceBody(), title_filter: filter.trim() || null },
        });
      } finally {
        doing = '';
      }
      // The preview and its button sit below the options: bring them into view.
      setTimeout(() => result?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
    });

  function pick(r: Remote) {
    chosen = r;
    void check();
  }

  const link = () =>
    run(async () => {
      doing = t('cal.linking');
      // The server only knows trackers it has received.
      await syncNow();
      const name = source === 'caldav' ? chosen?.name : preview?.name || new URL(url.trim().replace(/^webcals?:/i, 'https:')).hostname;
      await api('/api/v1/calendars', {
        method: 'POST',
        json: { tracker_id: tracker.id, source: sourceBody(), name, include_past: includePast, title_filter: filter.trim() || null },
      });
      await syncNow();
      doing = '';
      toast(t('cal.linkedToast', { name: name ?? '' }), { icon: '📆' });
      onlinked?.();
      url = '';
      password = '';
      preview = null;
      remotes = null;
      await loadFeeds();
    });

  const syncFeed = (f: Feed) =>
    run(async () => {
      await api(`/api/v1/calendars/${f.id}/sync`, { method: 'POST' });
      await syncNow();
      await loadFeeds();
    });

  const unlink = (f: Feed) =>
    run(async () => {
      if (!confirm(t('cal.unlinkConfirm', { name: f.name }))) return;
      await api(`/api/v1/calendars/${f.id}`, { method: 'DELETE' });
      toast(t('cal.unlinked'));
      await loadFeeds();
    });

  async function readFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    await run(async () => {
      const cal = parseIcs(await f.text());
      if (!cal.events.length) throw new Error(t('cal.dav.none'));
      file = { name: cal.name ?? f.name.replace(/\.ics$/i, ''), cal };
      filePreview();
    });
  }

  function filePreview() {
    if (!file) return;
    const now = Date.now();
    const f = filter.trim().toLocaleLowerCase();
    const evs = file.cal.events
      .filter((e) => !e.cancelled && (!f || e.summary.toLocaleLowerCase().includes(f)))
      .sort((a, b) => a.start.localeCompare(b.start));
    const up = evs.filter((e) => Date.parse(e.start) > now);
    preview = {
      name: file.name,
      total: evs.length,
      upcoming: up.length,
      past: evs.length - up.length,
      first_at: evs[0]?.start ?? null,
      next: up.slice(0, 3).map((e) => ({ title: e.summary, location: e.location, start: e.start, end: e.end, all_day: e.all_day })),
    };
  }

  const importFile = () =>
    run(async () => {
      if (!file) return;
      const items = await calendarItems(tracker.id, file.cal, { includePast, titleFilter: filter });
      const s = await db.write('importCalendar', tracker.id, file.name, items);
      toast(t('cal.imported', { added: s.added, updated: s.updated, removed: s.removed }), { icon: '📆' });
      onlinked?.();
      file = null;
      preview = null;
    });

  /**
   * Called when the tracker form is saved: a calendar that is ready (checked, not yet linked)
   * gets linked, or imported for a file, rather than silently dropped.
   * Returns false if that failed, so the form stays open with the error.
   */
  export async function finish(): Promise<boolean> {
    if (!adding || busy) return true;
    if (source === 'file') {
      if (file) await importFile();
    } else if (server && (preview || (source === 'caldav' && chosen) || (source === 'link' && url.trim()))) {
      await link();
    }
    return !error;
  }

  function when(b: Brief) {
    return b.all_day ? `${fmtDate(b.start)} · ${t('cal.allDay')}` : fmtDateTime(b.start);
  }
</script>

<div class="cal">
  <p class="small muted intro">{t('cal.intro')}</p>

  {#each feeds as f (f.id)}
    <div class="feed">
      <div class="head">
        <b>{f.name}</b> <span class="pill">{t(`cal.kind.${f.kind}`)}</span>
        <div class="small muted hint">{f.hint}</div>
      </div>
      {#if f.last_error}<div class="banner warn small">{f.last_error}</div>{/if}
      <div class="small muted">
        {f.last_sync_at ? t('cal.lastSync', { when: fmtRelative(Date.parse(f.last_sync_at), clock.now) }) : t('cal.neverSynced')}
        {#if f.stats}· {t('cal.stats', { upcoming: f.stats.upcoming, past: f.stats.past })}{/if}
      </div>
      <div class="small muted">{t('cal.every')}</div>
      <div class="row">
        <button type="button" class="btn small" disabled={busy} onclick={() => syncFeed(f)}>{t('cal.syncNow')}</button>
        <button type="button" class="btn small danger" disabled={busy} onclick={() => unlink(f)}>{t('cal.unlink')}</button>
      </div>
    </div>
  {/each}

  {#if !adding}
    <button type="button" class="btn small" onclick={() => (adding = true)}>＋ {t('cal.another')}</button>
  {:else}
    <div class="segmented" role="group">
      {#each ['link', 'caldav', 'file'] as const as s (s)}
        <button type="button" aria-pressed={source === s} onclick={() => { source = s; reset(); }}>{t(`cal.src.${s}`)}</button>
      {/each}
    </div>

    {#if source !== 'file' && !server}
      <p class="banner small">{t('cal.needServer')}</p>
    {:else if source === 'link'}
      <label class="field">
        <span>{t('cal.link.url')}</span>
        <input type="text" class="mono" bind:value={url} oninput={reset} placeholder="webcal://…" autocomplete="off" spellcheck="false" />
      </label>
      <button type="button" class="linkish small" aria-expanded={showHelp} onclick={() => (showHelp = !showHelp)}>{t('cal.link.help')}</button>
      {#if showHelp}
        <ol class="steps small">
          <li>{t('cal.link.step1')}</li>
          <li>{t('cal.link.step2')}</li>
          <li>{t('cal.link.step3')}</li>
          <li>{t('cal.link.step4')}</li>
        </ol>
        <p class="banner warn small">{t('cal.link.privacy')}</p>
      {/if}
    {:else if source === 'caldav'}
      <div class="field">
        <span>{t('cal.dav.service')}</span>
        <div class="segmented">
          <button type="button" aria-pressed={service === 'icloud'} onclick={() => (service = 'icloud')}>{t('cal.dav.icloud')}</button>
          <button type="button" aria-pressed={service === 'other'} onclick={() => (service = 'other')}>{t('cal.dav.other')}</button>
        </div>
      </div>
      {#if service === 'other'}
        <label class="field"><span>{t('cal.dav.server')}</span><input type="text" class="mono" bind:value={davServer} placeholder="https://cloud.example.org/remote.php/dav" autocomplete="off" spellcheck="false" /></label>
      {/if}
      <label class="field"><span>{t(service === 'icloud' ? 'cal.dav.userIcloud' : 'cal.dav.user')}</span><input type="text" bind:value={username} autocomplete="off" spellcheck="false" /></label>
      <label class="field"><span>{t(service === 'icloud' ? 'cal.dav.passwordIcloud' : 'cal.dav.password')}</span><input type="password" bind:value={password} autocomplete="new-password" /></label>
      {#if service === 'icloud'}
        <p class="small"><a href="https://account.apple.com/account/manage" target="_blank" rel="noreferrer">{t('cal.dav.appPassword')}</a></p>
      {/if}
      <p class="banner warn small">{t('cal.dav.privacy')}</p>
      {#if remotes === null}
        <div class="row end"><button type="button" class="btn primary" disabled={busy || !username.trim() || !password.trim()} onclick={connect}>{t('cal.dav.connect')}</button></div>
      {:else if remotes.length === 0}
        <p class="small muted">{t('cal.dav.none')}</p>
      {:else}
        <div class="field">
          <span>{t('cal.dav.pick')}</span>
          <div class="segmented">
            {#each remotes as r (r.url)}
              <button type="button" aria-pressed={chosen?.url === r.url} onclick={() => pick(r)}>
                {#if r.color}<i class="dot" style:background={r.color}></i>{/if}{r.name}
              </button>
            {/each}
          </div>
        </div>
      {/if}
    {:else}
      <p class="small muted">{t('cal.file.help')}</p>
      <label class="btn file">{t('cal.file.pick')}<input type="file" accept=".ics,text/calendar" onchange={readFile} /></label>
      {#if file}<span class="small muted"> {file.name}</span>{/if}
    {/if}

    {#if source === 'file' || server}
      <label class="toggle">
        <span>{t('cal.past')}<br /><span class="small muted">{t('cal.pastHelp')}</span></span>
        <input type="checkbox" bind:checked={includePast} />
      </label>
      <label class="field">
        <span>{t('cal.filter')}</span>
        <input type="text" bind:value={filter} placeholder={t('cal.filterPlaceholder')} oninput={() => (source === 'file' ? filePreview() : reset())} />
      </label>

      <div bind:this={result} class="result">
      {#if doing}<p class="small muted doing" role="status">⏳ {doing}</p>{/if}
      {#if error}<p class="banner warn small" role="alert">{error}</p>{/if}

      {#if preview}
        <div class="banner small preview">
          {t('cal.found', { name: preview.name ?? chosen?.name ?? '' })}<br />
          <b>{t('cal.counts', { total: preview.total, upcoming: preview.upcoming, past: preview.past })}</b>
          {#if preview.first_at}{t('cal.since', { date: fmtDate(preview.first_at) })}{/if}
        </div>
        {#if preview.next.length}
          <div class="small muted label">{t('cal.upcoming')}</div>
          {#each preview.next as b, i (i)}
            <div class="ev"><b>{b.title}</b>{#if b.location}{' · '}{b.location}{/if}<br /><span class="small muted">{when(b)}</span></div>
          {/each}
        {/if}
        <p class="small muted">{t('cal.notePreview')}</p>
      {/if}

      <div class="row end">
        {#if source === 'file'}
          <button type="button" class="btn primary" disabled={busy || !file} onclick={importFile}>{t('cal.file.do')}</button>
        {:else if preview}
          <button type="button" class="btn primary" disabled={busy} onclick={link}>{t('cal.link.do')}</button>
        {:else if source === 'link'}
          <button type="button" class="btn primary" disabled={busy || !url.trim()} onclick={check}>{t('cal.check')}</button>
        {:else if chosen}
          <button type="button" class="btn primary" disabled={busy} onclick={check}>{t('cal.check')}</button>
        {/if}
      </div>
      </div>
    {/if}
  {/if}
</div>

<style>
  .cal { display: grid; gap: 12px; }
  .intro { margin: 0; }
  .feed { display: grid; gap: 6px; background: var(--surface-2); border-radius: var(--radius-sm); padding: 12px 14px; }
  .hint { font-family: ui-monospace, monospace; font-size: 0.8rem; overflow-wrap: anywhere; }
  .pill { display: inline-block; padding: 0 8px; border-radius: 999px; background: color-mix(in srgb, #0090ff 15%, var(--surface)); color: #0a6dc2; font-size: 0.75rem; font-weight: 700; }
  .mono { font-family: ui-monospace, monospace; font-size: 0.9rem; }
  .field { margin-bottom: 0; }
  .linkish { justify-self: start; border: 0; background: none; padding: 0; color: var(--accent); text-decoration: underline; cursor: pointer; }
  .steps { margin: 0; padding-left: 22px; display: grid; gap: 4px; }
  .banner { margin: 0; }
  .toggle { display: flex; align-items: center; gap: 12px; justify-content: space-between; border-top: 1px solid var(--border); padding-top: 10px; }
  .toggle input { width: 22px; height: 22px; accent-color: var(--accent); flex: none; }
  .end { justify-content: flex-end; }
  .file { position: relative; overflow: hidden; justify-self: start; }
  .file input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
  .ev { padding: 6px 0; border-bottom: 1px solid var(--border); }
  .label { font-weight: 700; }
  .result { display: grid; gap: 12px; }
  .doing { margin: 0; }
  .dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 6px; }
</style>

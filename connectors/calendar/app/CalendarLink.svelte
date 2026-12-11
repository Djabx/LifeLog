<script lang="ts">
  import { lastError } from '@app/lib/server-errors';
  import { calName as accountName } from '@app/lib/account-names';
  import { db } from '@app/lib/db/client';
  import { fmtDate, fmtDateTime, fmtRelative, t } from '@app/lib/i18n/index.svelte';
  import { MANIFESTS, formDefaults } from '@app/lib/connectors/manifest';
  import { submitBody } from '@app/lib/connectors/form-hooks';
  import ConnectorForm from '@app/ui/components/ConnectorForm.svelte';
  import { calendarItems, parseIcs, type Calendar } from './ics';
  import { clock, toast } from '@app/lib/state.svelte';
  import { api, syncNow } from '@app/lib/sync/client';
  import { sync } from '@app/lib/sync/sync.svelte';
  import type { Tracker } from '@app/lib/types';
  import { caldavName, type CaldavAccount, type RemoteCalendar } from './caldav';
  import CaldavAccountForm from './CaldavAccountForm.svelte';
  import SourceLookForm from '@app/ui/components/SourceLookForm.svelte';
  import { lookOf, chosenLook, setLook } from '@app/lib/sources.svelte';

  /**
   * Calendars that feed a tracker: a public link or a calendar of a CalDAV account (set in
   * the general settings, or added here) read by the server (server mode), or an .ics file
   * imported on this device (always).
   */
  let { tracker, onfeeds, onlinked }: { tracker: Tracker; onfeeds?: (names: string[]) => void; onlinked?: () => void } =
    $props();

  interface Feed {
    id: string;
    tracker_id: string;
    kind: 'link' | 'caldav';
    name: string;
    hint: string;
    account_id: string | null;
    icon: string | null;
    /** What it brings: the fields of the manifest's `settings`. */
    settings: Record<string, string | boolean | null>;
    last_sync_at: string | null;
    last_error: string | null;
    stats: { upcoming: number; past: number; erased?: number } | null;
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
  type Remote = RemoteCalendar;
  const server = $derived(sync.mode === 'server' && !!sync.user);

  let feeds = $state<Feed[]>([]);
  let source = $state<'link' | 'caldav' | 'file'>('file');
  let adding = $state(true);
  let busy = $state(false);
  let error = $state('');

  let url = $state('');
  let showHelp = $state(false);
  let accounts = $state<CaldavAccount[]>([]);
  let accountId = $state<string | null>(null);
  /** Adding a new CalDAV account, inline. */
  let newAccount = $state(false);
  let remotes = $state<Remote[] | null>(null);
  let chosen = $state<Remote | null>(null);
  /** What a calendar brings (past events, title filter): declared in the manifest, same when adding and changing. */
  const settings = MANIFESTS.calendar.settings!;
  let options = $state(formDefaults(settings));
  const includePast = $derived(options.include_past === true);
  const filter = $derived(String(options.title_filter ?? ''));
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
      const [r, a] = await Promise.all([
        api<{ calendars: Feed[] }>('/api/v1/calendars'),
        api<{ accounts: CaldavAccount[] }>('/api/v1/caldav-accounts').catch(() => ({
          accounts: [] as CaldavAccount[],
        })),
      ]);
      accounts = a.accounts;
      if (accountId && !accounts.some((x) => x.id === accountId)) {
        accountId = null;
        remotes = null;
      }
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
    return { kind: 'account', account: accountId, calendar: chosen?.url ?? '', name: chosen?.name ?? null };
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

  function pickSource(s: typeof source) {
    source = s;
    reset();
    // A single account: its calendars right away.
    if (s === 'caldav' && !accountId && accounts.length === 1) void chooseAccount(accounts[0]);
  }

  function showCalendars(list: Remote[]) {
    remotes = list;
    // A single calendar: no choice to make.
    if (list.length === 1) pick(list[0]);
  }

  /** Picks one of the stored accounts, and lists its calendars. */
  const chooseAccount = (a: CaldavAccount) =>
    run(async () => {
      accountId = a.id;
      newAccount = false;
      remotes = null;
      chosen = null;
      preview = null;
      const r = await api<{ calendars: Remote[] }>(`/api/v1/caldav-accounts/${a.id}/calendars`);
      showCalendars(r.calendars);
    });

  function accountAdded(a: CaldavAccount, list: Remote[]) {
    newAccount = false;
    toast(t('accounts.addedCaldav', { name: accountName(a), calendars: list.length }), { icon: '📆' });
    accounts = [...accounts.filter((x) => x.id !== a.id), a];
    accountId = a.id;
    chosen = null;
    preview = null;
    showCalendars(list);
  }

  /** What is running, shown under the form (reading a calendar can take a few seconds). */
  let doing = $state('');
  let result = $state<HTMLElement>();

  const check = () =>
    run(async () => {
      doing = t('calendar.reading');
      try {
        preview = await api<Preview>('/api/v1/calendars/preview', {
          method: 'POST',
          json: { source: sourceBody(), settings: submitBody(settings, options) },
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
      doing = t('calendar.linking');
      // The server only knows trackers it has received.
      await syncNow();
      const name =
        source === 'caldav'
          ? chosen?.name
          : preview?.name || new URL(url.trim().replace(/^webcals?:/i, 'https:')).hostname;
      await api('/api/v1/calendars', {
        method: 'POST',
        json: {
          tracker_id: tracker.id,
          source: sourceBody(),
          name,
          settings: submitBody(settings, options),
        },
      });
      await syncNow();
      doing = '';
      toast(t('calendar.linkedToast', { name: name ?? '' }), { icon: '📆' });
      onlinked?.();
      url = '';
      preview = null;
      chosen = null;
      remotes = null;
      await loadFeeds();
    });

  const syncFeed = (f: Feed) =>
    run(async () => {
      await api(`/api/v1/calendars/${f.id}/sync`, { method: 'POST' });
      await syncNow();
      await loadFeeds();
    });

  /** The name of a calendar: what the user chose, else the one the calendar has. */
  const shown = (f: Feed) => lookOf(`cal:${f.id}`)?.label || f.name;
  /** The calendar whose name and icon are being changed. */
  let looking = $state<string | null>(null);
  async function saveLook(f: Feed, name: string, icon: string) {
    await setLook(`cal:${f.id}`, name, icon);
    looking = null;
    toast(t('look.saved'), { icon: icon || '📆' });
  }

  /** The calendar whose settings are being changed, and the values being typed. */
  let filtering = $state<string | null>(null);
  let edited = $state(formDefaults(settings));
  function editFilterOf(f: Feed) {
    if (filtering === f.id) {
      filtering = null;
      return;
    }
    filtering = f.id;
    edited = {
      ...formDefaults(settings),
      ...Object.fromEntries(Object.entries(f.settings).map(([k, v]) => [k, v ?? ''])),
    };
  }
  const saveFilter = (f: Feed) =>
    run(async () => {
      doing = t('calendar.reading');
      const submit = settings.submit!;
      await api(submit.path.replace('{id}', f.id), { method: submit.method, json: submitBody(settings, edited) });
      await syncNow();
      filtering = null;
      toast(t('calendar.filterSaved'), { icon: '📆' });
      await loadFeeds();
    });

  const reimport = (f: Feed) =>
    run(async () => {
      if (!confirm(t('reimport.confirmCal', { name: shown(f) }))) return;
      doing = t('calendar.reading');
      await api(`/api/v1/calendars/${f.id}/reimport`, { method: 'POST' });
      await syncNow();
      toast(t('reimport.done', { name: shown(f) }), { icon: '♻️' });
      await loadFeeds();
    });

  const unlink = (f: Feed) =>
    run(async () => {
      if (!confirm(t('calendar.unlinkConfirm', { name: shown(f) }))) return;
      const trash = confirm(t('origin.trashAsk', { name: shown(f) }));
      await api(`/api/v1/calendars/${f.id}${trash ? '?entries=trash' : ''}`, { method: 'DELETE' });
      toast(t('calendar.unlinked'));
      await loadFeeds();
    });

  async function readFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    await run(async () => {
      const cal = parseIcs(await f.text());
      if (!cal.events.length) throw new Error(t('calendar.dav.none'));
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
      next: up
        .slice(0, 3)
        .map((e) => ({ title: e.summary, location: e.location, start: e.start, end: e.end, all_day: e.all_day })),
    };
  }

  const importFile = () =>
    run(async () => {
      if (!file) return;
      const items = await calendarItems(tracker.id, file.cal, { includePast, titleFilter: filter });
      const s = await db.write('importCalendar', tracker.id, file.name, items);
      toast(t('calendar.imported', { added: s.added, updated: s.updated, removed: s.removed }), { icon: '📆' });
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
    return b.all_day ? `${fmtDate(b.start)} · ${t('calendar.allDay')}` : fmtDateTime(b.start);
  }
</script>

<div class="cal">
  <p class="small muted intro">{t('calendar.intro')}</p>

  {#each feeds as f (f.id)}
    <div class="feed">
      <div class="head">
        <span aria-hidden="true">{lookOf(`cal:${f.id}`)?.icon || f.icon || '📆'}</span> <b>{shown(f)}</b>
        <span class="pill">{t(`calendar.kind.${f.kind}`)}</span>
        <div class="small muted hint">{f.hint}</div>
      </div>
      {#if f.last_error}<div class="banner warn small">{lastError(f.last_error)}</div>{/if}
      <div class="small muted">
        {f.last_sync_at
          ? t('calendar.lastSync', { when: fmtRelative(Date.parse(f.last_sync_at), clock.now) })
          : t('calendar.neverSynced')}
        {#if f.stats}· {t('calendar.stats', { upcoming: f.stats.upcoming, past: f.stats.past })}{/if}
      </div>
      {#if f.stats?.erased}<div class="small muted">🕳️ {t('erased.cal', { n: f.stats.erased })}</div>{/if}
      <div class="small muted">{t('calendar.every')}</div>
      {#if looking === f.id}
        <SourceLookForm
          name={chosenLook(`cal:${f.id}`)?.name ?? null}
          icon={chosenLook(`cal:${f.id}`)?.icon ?? null}
          defaultName={f.name}
          defaultIcon="📆"
          onsave={(n, i) => saveLook(f, n, i)}
          oncancel={() => (looking = null)}
        />
      {/if}
      {#if filtering === f.id}
        <div class="editfilter">
          <ConnectorForm form={settings} bind:values={edited} />
          <p class="small muted">{t('calendar.settingsKept')}</p>
          <div class="row">
            <button type="button" class="btn small primary" disabled={busy} onclick={() => saveFilter(f)}>
              {t('common.save')}
            </button>
            <button type="button" class="btn small" onclick={() => (filtering = null)}>{t('common.cancel')}</button>
          </div>
        </div>
      {/if}
      <div class="row">
        <button type="button" class="btn small" disabled={busy} onclick={() => syncFeed(f)}>
          {t('calendar.syncNow')}
        </button>
        <button
          type="button"
          class="btn small"
          aria-expanded={looking === f.id}
          onclick={() => (looking = looking === f.id ? null : f.id)}
        >
          🎨 {t('look.edit')}
        </button>
        <button type="button" class="btn small" aria-expanded={filtering === f.id} onclick={() => editFilterOf(f)}>
          🔎 {t('calendar.editFilter')}
        </button>
        <button type="button" class="btn small" disabled={busy} onclick={() => reimport(f)}>
          ♻️ {t('reimport.button')}
        </button>
        <button type="button" class="btn small danger" disabled={busy} onclick={() => unlink(f)}>
          {t('calendar.unlink')}
        </button>
      </div>
    </div>
  {/each}

  {#if !adding}
    <button type="button" class="btn small" onclick={() => (adding = true)}>＋ {t('calendar.another')}</button>
  {:else}
    <div class="segmented" role="group">
      {#each ['link', 'caldav', 'file'] as const as s (s)}
        <button type="button" aria-pressed={source === s} onclick={() => pickSource(s)}>
          {t(`calendar.src.${s}`)}
        </button>
      {/each}
    </div>

    {#if source !== 'file' && !server}
      <p class="banner small">{t('calendar.needServer')}</p>
    {:else if source === 'link'}
      <label class="field">
        <span>{t('calendar.link.url')}</span>
        <input
          type="text"
          class="mono"
          bind:value={url}
          oninput={reset}
          placeholder="webcal://…"
          autocomplete="off"
          spellcheck="false"
        />
      </label>
      <button type="button" class="linkish small" aria-expanded={showHelp} onclick={() => (showHelp = !showHelp)}>
        {t('calendar.link.help')}
      </button>
      {#if showHelp}
        <ol class="steps small">
          <li>{t('calendar.link.step1')}</li>
          <li>{t('calendar.link.step2')}</li>
          <li>{t('calendar.link.step3')}</li>
          <li>{t('calendar.link.step4')}</li>
        </ol>
        <p class="banner warn small">{t('calendar.link.privacy')}</p>
      {/if}
    {:else if source === 'caldav'}
      {#if newAccount || !accounts.length}
        <p class="small muted">
          {t(accounts.length ? 'calendar.dav.newAccountHelp' : 'calendar.dav.firstAccountHelp')}
        </p>
        <CaldavAccountForm
          oncreated={accountAdded}
          oncancel={accounts.length ? () => (newAccount = false) : undefined}
        />
      {:else}
        <div class="field">
          <span>{t('calendar.dav.account')}</span>
          <div class="segmented" role="group" aria-label={t('calendar.dav.account')}>
            {#each accounts as a (a.id)}
              <button type="button" aria-pressed={accountId === a.id} onclick={() => chooseAccount(a)}>
                {accountName(a)}
              </button>
            {/each}
            <button type="button" onclick={() => (newAccount = true)}>＋ {t('forge.newAccount')}</button>
          </div>
        </div>
      {/if}
      {#if newAccount || remotes === null}
        <!-- an account to pick or add first -->
      {:else if remotes.length === 0}
        <p class="small muted">{t('calendar.dav.none')}</p>
      {:else}
        <div class="field">
          <span>{t('calendar.dav.pick')}</span>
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
      <p class="small muted">{t('calendar.file.help')}</p>
      <label class="btn file">
        {t('calendar.file.pick')}<input type="file" accept=".ics,text/calendar" onchange={readFile} />
      </label>
      {#if file}<span class="small muted"> {file.name}</span>{/if}
    {/if}

    {#if source === 'file' || server}
      <div
        role="presentation"
        oninput={(e) => {
          // Typing a filter changes what the preview shows; the switch for past events does not.
          if ((e.target as HTMLInputElement).type !== 'text') return;
          if (source === 'file') filePreview();
          else reset();
        }}
      >
        <ConnectorForm form={settings} bind:values={options} />
      </div>

      <div bind:this={result} class="result">
        {#if doing}<p class="small muted doing" role="status">⏳ {doing}</p>{/if}
        {#if error}<p class="banner warn small" role="alert">{error}</p>{/if}

        {#if preview}
          <div class="banner small preview">
            {t('calendar.found', { name: preview.name ?? chosen?.name ?? '' })}<br />
            <b>{t('calendar.counts', { total: preview.total, upcoming: preview.upcoming, past: preview.past })}</b>
            {#if preview.first_at}{t('calendar.since', { date: fmtDate(preview.first_at) })}{/if}
          </div>
          {#if preview.next.length}
            <div class="small muted label">{t('calendar.upcoming')}</div>
            {#each preview.next as b, i (i)}
              <div class="ev">
                <b>{b.title}</b>{#if b.location}{' · '}{b.location}{/if}<br /><span class="small muted">{when(b)}</span>
              </div>
            {/each}
          {/if}
          <p class="small muted">{t('calendar.notePreview')}</p>
        {/if}

        <div class="row end">
          {#if source === 'file'}
            <button type="button" class="btn primary" disabled={busy || !file} onclick={importFile}>
              {t('calendar.file.do')}
            </button>
          {:else if preview}
            <button type="button" class="btn primary" disabled={busy} onclick={link}>{t('calendar.link.do')}</button>
          {:else if source === 'link'}
            <button type="button" class="btn primary" disabled={busy || !url.trim()} onclick={check}>
              {t('calendar.check')}
            </button>
          {:else if chosen}
            <button type="button" class="btn primary" disabled={busy} onclick={check}>{t('calendar.check')}</button>
          {/if}
        </div>
      </div>
    {/if}
  {/if}
</div>

<style>
  .cal {
    display: grid;
    gap: 12px;
  }
  .row {
    flex-wrap: wrap;
  }
  .intro {
    margin: 0;
  }
  .feed {
    display: grid;
    gap: 6px;
    background: var(--surface-2);
    border-radius: var(--radius-sm);
    padding: 12px 14px;
  }
  .hint {
    font-family: ui-monospace, monospace;
    font-size: 0.8rem;
    overflow-wrap: anywhere;
  }
  .pill {
    display: inline-block;
    padding: 0 8px;
    border-radius: 999px;
    background: color-mix(in srgb, #0090ff 15%, var(--surface));
    color: #0a6dc2;
    font-size: 0.75rem;
    font-weight: 700;
  }
  .mono {
    font-family: ui-monospace, monospace;
    font-size: 0.9rem;
  }
  .field {
    margin-bottom: 0;
  }
  .linkish {
    justify-self: start;
    border: 0;
    background: none;
    padding: 0;
    color: var(--accent);
    text-decoration: underline;
    cursor: pointer;
  }
  .steps {
    margin: 0;
    padding-left: 22px;
    display: grid;
    gap: 4px;
  }
  .banner {
    margin: 0;
  }
  .end {
    justify-content: flex-end;
  }
  .file {
    position: relative;
    overflow: hidden;
    justify-self: start;
  }
  .file input {
    position: absolute;
    inset: 0;
    opacity: 0;
    cursor: pointer;
  }
  .ev {
    padding: 6px 0;
    border-bottom: 1px solid var(--border);
  }
  .label {
    font-weight: 700;
  }
  .result {
    display: grid;
    gap: 12px;
  }
  .doing {
    margin: 0;
  }
  .dot {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    margin-right: 6px;
  }
</style>

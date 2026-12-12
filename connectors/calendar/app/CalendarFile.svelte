<script lang="ts">
  import { db } from '@app/lib/db/client';
  import { fmtDate, fmtDateTime, t } from '@app/lib/i18n/index.svelte';
  import { MANIFESTS, formDefaults } from '@app/lib/connectors/manifest';
  import ConnectorForm from '@app/ui/components/ConnectorForm.svelte';
  import { calendarItems, parseIcs, type Calendar, type CalendarImportSummary } from './ics';
  import { toast } from '@app/lib/state.svelte';
  import type { Tile } from '@app/lib/types';

  /**
   * An .ics file imported on this device, whatever the mode (the server reads calendars through
   * the generic links of the connector instead). Called from the tile form: `finish` imports a
   * file that was checked but not imported yet, rather than dropping it.
   */
  let { tile, onlinked }: { tile: Tile; onlinked?: () => void } = $props();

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

  let busy = $state(false);
  let error = $state('');
  /** What a calendar brings (past events, title filter): declared in the manifest. */
  const settings = MANIFESTS.calendar.settings!;
  let options = $state(formDefaults(settings));
  const includePast = $derived(options.include_past === true);
  const filter = $derived(String(options.title_filter ?? ''));
  let preview = $state<Preview | null>(null);
  let file = $state<{ name: string; cal: Calendar } | null>(null);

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
      const items = await calendarItems(tile.id, file.cal, { includePast, titleFilter: filter });
      const s = (await db.write('importFrom', 'calendar', tile.id, file.name, items)) as CalendarImportSummary;
      toast(t('calendar.imported', { added: s.added, updated: s.updated, removed: s.removed }), { icon: '📆' });
      onlinked?.();
      file = null;
      preview = null;
    });

  /** Called when the tile form is saved: a file that is ready gets imported. False if that failed. */
  export async function finish(): Promise<boolean> {
    if (busy) return true;
    if (file) await importFile();
    return !error;
  }

  function when(b: Brief) {
    return b.all_day ? `${fmtDate(b.start)} · ${t('calendar.allDay')}` : fmtDateTime(b.start);
  }
</script>

<div class="cal">
  <p class="small muted">{t('calendar.file.help')}</p>
  <label class="btn file">
    {t('calendar.file.pick')}<input type="file" accept=".ics,text/calendar" onchange={readFile} />
  </label>
  {#if file}<span class="small muted"> {file.name}</span>{/if}

  <div
    role="presentation"
    oninput={(e) => {
      // Typing a filter changes what the preview shows; the switch for past events does not.
      if ((e.target as HTMLInputElement).type === 'text') filePreview();
    }}
  >
    <ConnectorForm form={settings} bind:values={options} />
  </div>

  {#if error}<p class="banner warn small" role="alert">{error}</p>{/if}
  {#if preview}
    <div class="banner small preview">
      {t('calendar.found', { name: preview.name ?? '' })}<br />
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
    <button type="button" class="btn primary" disabled={busy || !file} onclick={importFile}>
      {t('calendar.file.do')}
    </button>
  </div>
</div>

<style>
  .cal {
    display: grid;
    gap: 12px;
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
</style>

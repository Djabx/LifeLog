<script lang="ts">
  import { confirmAction } from '../../lib/confirm.svelte';
  import { createFolds } from '../../lib/folds.svelte';
  import { app, toast } from '../../lib/state.svelte';
  import { db } from '../../lib/db/client';
  import { fmtDate, i18n, setLang, t, type Lang } from '../../lib/i18n/index.svelte';
  import { back, go, hashParams } from '../../lib/router.svelte';
  import { sniff } from '../../lib/io/sniff';
  import { gunzip, isGzip } from '../../lib/io/fit';
  import { traceFormat } from '../../lib/io/track';
  import { importerOf } from '../../lib/connectors/registry';
  import GpxImport from '../components/GpxImport.svelte';
  import RestoreErased from '../components/RestoreErased.svelte';
  import type { ErasedGroup } from '../../lib/types';
  import { importBackup, isBackup } from '../../lib/io/backup';
  import { EXPORT_FORMATS, exportAs as exportData, type ExportKind } from '../../lib/io/export';
  import { readZipEntries, type ZipEntry } from '../../lib/io/zip';
  import { APP_VERSION, TRASH_DAYS, purgeDate } from '../../lib/db/store';
  import { APP_COMMIT } from '../../lib/pwa.svelte';
  import SyncPanel from '../components/SyncPanel.svelte';
  import Fold from '../components/Fold.svelte';
  import AboutContent from '../components/AboutContent.svelte';
  import DemoButton from '../components/DemoButton.svelte';
  import { tagNames } from '../../lib/domain/groups';
  import TagsManager from '../components/TagsManager.svelte';
  import TrashEvents from '../components/TrashEvents.svelte';
  import { memoryWarning } from '../../lib/storage';
  import { fmtBytes } from '../../lib/attach';
  import { sync } from '../../lib/sync/sync.svelte';

  let busy = $state(false);
  /** An import that was refused for erased items, to offer to restore them. */
  let restore = $state<{ bytes: Uint8Array; groups: ErasedGroup[] } | null>(null);
  let persisted = $state<boolean | null>(null);
  const host = location.host;
  /** Where the data lives: only this browser, or the server too. */
  const storageMessage = $derived(
    !app.persistent
      ? memoryWarning(app.storageProblem, sync.mode === 'server' && !!sync.user)
      : sync.mode === 'server' && sync.user
        ? t('settings.storage.synced', { host })
        : sync.mode === 'server'
          ? t('settings.storage.signedOut', { host })
          : persisted === false
            ? t('settings.storage.notPersisted')
            : t('settings.storage.ok'),
  );
  const dataWarn = $derived(!app.persistent || (sync.mode === 'server' ? !sync.user : persisted === false));
  /** Summaries shown under the title of folded tiles. */
  const dataSummary = $derived(
    !app.persistent
      ? t('settings.sum.atRisk')
      : sync.mode === 'server' && sync.user
        ? t('settings.sum.server', { host })
        : t('settings.sum.local'),
  );
  const syncSummary = $derived(
    sync.mode === 'solo'
      ? t('settings.sum.solo')
      : !sync.user
        ? t('settings.sum.signedOut')
        : sync.user.display_name || sync.identities.find((i) => i.label)?.label || t('sync.signedIn'),
  );

  const LANGS = [
    ['fr', 'Français'],
    ['en', 'English'],
  ] as const;
  /** Only one tile open at a time: opening one closes the previous. */
  // « Réglages » links from a tile open the accounts straight away.
  const asked = hashParams().get('fold');
  const fold = createFolds(asked === 'accounts' ? 'sync' : asked === 'tags' ? 'tags' : null).fold;
  $effect(() => {
    navigator.storage?.persisted?.().then((p) => (persisted = p));
  });

  /** The export being prepared, with its attached files once they are counted. */
  let exporting = $state<{ done: number; total: number } | null>(null);
  async function exportAs(kind: ExportKind) {
    busy = true;
    exporting = { done: 0, total: 0 };
    try {
      await exportData(kind, undefined, (done, total) => (exporting = { done, total }));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      busy = false;
      exporting = null;
    }
  }

  /** The file a connector reads, with its screen. */
  let connectorFile = $state<{ file: File; Screen: NonNullable<ReturnType<typeof importerOf>>['Screen'] } | null>(null);
  /** GPX / TCX files waiting for a tile. */
  let traceFiles = $state<File[] | null>(null);

  /** True when every file is a GPX, TCX or FIT trace (possibly gzip-compressed). */
  async function allTraces(files: File[]): Promise<boolean> {
    for (const f of files) {
      let head: Uint8Array = new Uint8Array(await f.slice(0, 2048).arrayBuffer());
      if (isGzip(head)) {
        // A compressed file counts when what is inside is a trace.
        try {
          head = (await gunzip(new Uint8Array(await f.arrayBuffer()))).subarray(0, 2048);
        } catch {
          return false;
        }
      }
      if (!traceFormat(head)) return false;
    }
    return files.length > 0;
  }

  /** Tells why rows were skipped, unless it is only that they were already here. */
  function reportSkipped(reasons: Record<string, number> | undefined) {
    const odd = Object.entries(reasons ?? {}).filter(([r]) => !r.endsWith(': already here'));
    if (odd.length)
      toast(t('settings.import.reasons', { reasons: odd.map(([r, n]) => `${r} (${n})`).join(' ; ') }), {}, 20000);
  }

  /** One import for everything: what the file is decides what happens next. */
  async function importFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const all = [...(input.files ?? [])];
    input.value = '';
    const file = all[0];
    if (!file) return;
    if (await allTraces(all)) {
      traceFiles = all;
      return;
    }
    if (all.length > 1) toast(t('settings.import.mixed'), {}, 8000);
    const kind = await sniff(file);
    if (kind === 'zip' || kind === 'xml') {
      let own = false;
      let entries: ZipEntry[] | null = null;
      if (kind === 'zip') {
        try {
          entries = await readZipEntries(file);
          own = isBackup(entries);
        } catch {
          // not readable as a zip: the server says so if it is sent
        }
      }
      if (own) return restoreBackup(file);
      const importer = importerOf(kind, entries);
      if (!importer) {
        toast(t('settings.import.unknown'), {}, 8000);
        return;
      }
      // These files can weigh gigabytes: the server reads them.
      if (sync.mode === 'server' && sync.user) connectorFile = { file, Screen: importer.Screen };
      else toast(t(importer.needsServer), {}, 8000);
      return;
    }
    if (kind !== 'sqlite' && kind !== 'json') {
      toast(t('settings.import.unknown'), {}, 8000);
      return;
    }
    busy = true;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const sum = await db.write('importFile', bytes);
      if (sum.erased?.length) restore = { bytes, groups: sum.erased };
      toast(
        t('settings.import.done', { inserted: sum.inserted, updated: sum.updated, ignored: sum.ignored }),
        {},
        8000,
      );
      if (sum.stillDeleted) toast(t('settings.import.stillDeleted', { n: sum.stillDeleted }), { icon: '🗑️' }, 12000);
      if (!sum.erased?.length) reportSkipped(sum.reasons);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), {}, 8000);
    } finally {
      busy = false;
    }
  }

  /** Lifts the erasure of the chosen items, then imports the same file again. */
  async function restoreErased(ids: string[]) {
    if (!restore) return;
    busy = true;
    try {
      await db.write('liftErasures', ids);
      const sum = await db.write('importFile', restore.bytes);
      toast(
        t('settings.import.done', { inserted: sum.inserted, updated: sum.updated, ignored: sum.ignored }),
        {},
        8000,
      );
      restore = null;
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), {}, 8000);
    } finally {
      busy = false;
    }
  }

  async function restoreBackup(file: File) {
    busy = true;
    try {
      const sum = await importBackup(file);
      toast(
        t('settings.import.done', { inserted: sum.inserted, updated: sum.updated, ignored: sum.ignored }),
        {},
        8000,
      );
      if (sum.stillDeleted) toast(t('settings.import.stillDeleted', { n: sum.stillDeleted }), { icon: '🗑️' }, 12000);
      if (sum.files || sum.filesSkipped)
        toast(t('settings.import.files', { n: sum.files, skipped: sum.filesSkipped }), { icon: '📎' }, 8000);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), {}, 8000);
    } finally {
      busy = false;
    }
  }

  const ROOMS = [100, 250, 500, 1024, 2048].map((mb) => mb * 1024 * 1024);
  let room = $state({ used: 0, cap: ROOMS[0] });
  $effect(() => {
    void app.rev;
    void db.call('attachmentUsage').then((r) => (room = r));
  });
  async function setRoom(e: Event) {
    await db.call('setAttachmentCap', Number((e.currentTarget as HTMLSelectElement).value));
    room = await db.call('attachmentUsage');
  }
</script>

<div class="page">
  <header class="topbar">
    <button class="icon-btn" onclick={back} aria-label={t('common.back')}>←</button>
    <h1>{t('settings.title')}</h1>
  </header>

  <div class="folds">
    <Fold
      id="language"
      icon="🌍"
      color="#0090ff"
      title={t('settings.language')}
      summary={LANGS.find(([c]) => c === i18n.lang)?.[1]}
      {...fold('language')}
    >
      <div class="segmented">
        {#each LANGS as [code, label] (code)}
          <button aria-pressed={i18n.lang === code} onclick={() => setLang(code as Lang)}>{label}</button>
        {/each}
      </div>
    </Fold>

    <Fold
      id="sync"
      icon="🔄"
      color="#6e56cf"
      title={t('sync.title')}
      summary={syncSummary}
      warn={sync.mode === 'server' && !sync.user}
      {...fold('sync')}
    >
      <SyncPanel />
    </Fold>

    <Fold
      id="data"
      icon="💾"
      color="#46a758"
      title={t('settings.data')}
      summary={dataSummary}
      warn={dataWarn}
      {...fold('data')}
    >
      <div class="card">
        <p class={['banner', { warn: dataWarn }]} style="margin-top:0">
          {storageMessage}
          {#if app.storageProblem?.issue === 'locked'}<button class="btn small retry" onclick={() => location.reload()}>
              {t('storage.retry')}
            </button>{/if}
          {#if app.storageProblem}<br /><span class="small muted">{app.storageProblem.detail}</span>{/if}
        </p>
        <div class="attach">
          <h3>{t('settings.attach.title')}</h3>
          <p class="small muted" style="margin:0 0 8px">{t('settings.attach.help')}</p>
          <p style="margin:0 0 8px">
            {t('settings.attach.usage', { used: fmtBytes(room.used), cap: fmtBytes(room.cap) })}
          </p>
          <label class="field">
            <span>{t('settings.attach.cap')}</span>
            <select value={String(room.cap)} onchange={setRoom}>
              {#each ROOMS as r (r)}<option value={String(r)}>{fmtBytes(r)}</option>{/each}
              {#if !ROOMS.includes(room.cap)}<option value={String(room.cap)}>{fmtBytes(room.cap)}</option>{/if}
            </select>
          </label>
        </div>
        {#if restore}
          <RestoreErased groups={restore.groups} {busy} onrestore={restoreErased} oncancel={() => (restore = null)} />
        {:else if connectorFile}
          <connectorFile.Screen file={connectorFile.file} onclose={() => (connectorFile = null)} />
        {:else if traceFiles}
          <GpxImport files={traceFiles} onclose={() => (traceFiles = null)} />
        {:else}
          <label class="drop">
            <span aria-hidden="true">📥</span>
            <b>{t('settings.import')}</b>
            <span class="small muted">{t('settings.import.help')}</span>
            <span class="formats">
              <i>💾 {t('settings.import.fmt.backup')}</i><i>❤️ {t('settings.import.fmt.health')}</i><i>
                🗺️ {t('settings.import.fmt.trace')}
              </i><i>🟧 {t('settings.import.fmt.strava')}</i>
            </span>
            <!-- No accept attribute: iOS does not know the .sqlite extension and greys the file out in its picker.
                 What the file is gets read from its content. -->
            <input type="file" multiple onchange={importFile} disabled={busy} aria-label={t('settings.import')} />
          </label>
          <div class="demo-row"><DemoButton /></div>
        {/if}
        {#if !restore && !connectorFile && !traceFiles}
          <h3>{t('settings.export')}</h3>
          <div class="row">
            {#each EXPORT_FORMATS as f (f.id)}
              <button class="btn" disabled={busy} onclick={() => exportAs(f.id)}>{t(f.label)}</button>
            {/each}
          </div>
          <p class="small muted" style="margin:8px 0 0" role="status">
            {#if exporting}
              ⏳ {exporting.total ? t('settings.export.files', exporting) : t('settings.export.busy')}
            {/if}
          </p>
        {/if}
      </div>
    </Fold>

    <Fold
      id="tags"
      icon="🏷️"
      color="#8e4ec6"
      title={t('settings.tags')}
      summary={t('settings.sum.tags', { n: tagNames([...app.tiles, ...app.archived]).length })}
      {...fold('tags')}
    >
      <TagsManager />
    </Fold>

    {#if app.archived.length}
      <Fold
        id="archived"
        icon="📦"
        color="#f76b15"
        title={t('settings.archived')}
        summary={t('settings.sum.archived', { n: app.archived.length })}
        {...fold('archived')}
      >
        <p class="small muted">{t('settings.archived.help')}</p>
        <ul class="list card" style="padding:0 16px">
          {#each app.archived as tr (tr.id)}
            <li class="row" style="padding:8px 0">
              <button class="grow linkish" onclick={() => go(`t/${tr.id}`)}>{tr.icon ?? ''} {tr.name}</button>
              <button class="btn small" onclick={() => db.write('setArchived', tr.id, false)}>
                {t('form.unarchive')}
              </button>
            </li>
          {/each}
        </ul>
      </Fold>
    {/if}

    {#if app.deleted.length || app.deletedEvents.length}
      <Fold
        id="trash"
        icon="🗑️"
        color="#e5484d"
        title={t('settings.trash')}
        summary={t('settings.sum.trash', { n: app.deleted.length + app.deletedEvents.length })}
        {...fold('trash')}
      >
        <p class="small muted">{t('settings.trash.help')}</p>
        <div class="card trash">
          {#if app.deleted.length}
            <h3 class="trash-sub">{t('settings.trash.tiles')} · {app.deleted.length}</h3>
            <ul class="list">
              {#each app.deleted as tr (tr.id)}
                <li class="row" style="padding:8px 0">
                  <div class="grow">
                    <div>{tr.icon ?? ''} {tr.name}</div>
                    <div class="small muted">
                      {t('settings.trash.meta', {
                        date: fmtDate(tr.deleted_at!),
                        n: tr.event_count,
                        purge: fmtDate(purgeDate(tr.deleted_at!)),
                      })}
                    </div>
                  </div>
                  <div class="trash-actions">
                    <button
                      class="btn small"
                      onclick={async () => {
                        await db.write('restoreTile', tr.id);
                        toast(t('settings.trash.restored', { name: tr.name }), { icon: '♻️' });
                      }}
                    >
                      {t('settings.trash.restore')}
                    </button>
                    <button
                      class="btn small danger"
                      onclick={async () => {
                        if (
                          !(await confirmAction(
                            t('settings.trash.purgeConfirm', { name: tr.name, n: tr.event_count }),
                            t('settings.trash.purge'),
                          ))
                        )
                          return;
                        await db.write('purgeTile', tr.id);
                        toast(t('settings.trash.purged', { name: tr.name }), { icon: '🔥' });
                      }}
                    >
                      {t('settings.trash.purge')}
                    </button>
                  </div>
                </li>
              {/each}
            </ul>
          {/if}
          {#if app.deletedEvents.length}
            <h3 class="trash-sub">{t('settings.trash.events')} · {app.deletedEvents.length}</h3>
            <TrashEvents events={app.deletedEvents} />
          {/if}
          <div class="trash-empty">
            <button
              class="btn small danger"
              onclick={async () => {
                if (
                  !(await confirmAction(
                    t('settings.trash.emptyConfirm', { n: app.deleted.length + app.deletedEvents.length }),
                    t('settings.trash.empty'),
                  ))
                )
                  return;
                await db.write('emptyTrash');
                toast(t('settings.trash.emptied'), { icon: '🔥' });
              }}
            >
              🔥 {t('settings.trash.empty')}
            </button>
          </div>
        </div>
      </Fold>
    {/if}

    <Fold
      id="about"
      icon="💜"
      color="#8d8d8d"
      title={t('settings.about')}
      summary={t('settings.versionCommit', { v: APP_VERSION, c: APP_COMMIT })}
      {...fold('about')}
    >
      <AboutContent />
    </Fold>
  </div>
</div>

<style>
  .folds {
    display: grid;
    gap: 12px;
    margin-top: 12px;
  }
  .drop {
    position: relative;
    display: grid;
    gap: 4px;
    justify-items: center;
    text-align: center;
    padding: 20px 12px;
    margin: 4px 0 12px;
    border: 2px dashed var(--accent);
    border-radius: var(--radius-sm);
    background: var(--surface);
    cursor: pointer;
    font-size: 1rem;
  }
  .drop b {
    font-family: var(--font-display);
    font-size: 1.05rem;
  }
  .drop input {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    opacity: 0;
  }
  .drop:focus-within {
    outline: 3px solid var(--accent);
    outline-offset: 2px;
  }
  .demo-row {
    margin: 0 0 12px;
  }
  .formats {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    justify-content: center;
    margin-top: 8px;
  }
  .formats i {
    font-style: normal;
    font-size: 0.75rem;
    font-weight: 700;
    background: var(--surface-2);
    border-radius: 999px;
    padding: 3px 10px;
  }
  .trash {
    padding: 4px 16px 4px;
  }
  .trash .trash-sub {
    font-family: inherit;
    font-size: 0.75rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin: 12px 0 0;
  }
  .trash ul + .trash-sub {
    border-top: 1px solid var(--border);
    padding-top: 12px;
  }
  h3 {
    font-size: 1rem;
    margin: 16px 0 8px;
  }
  .trash-empty {
    display: flex;
    justify-content: flex-end;
    border-top: 1px solid var(--border);
    padding: 12px 0 8px;
  }
  .trash-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    justify-content: flex-end;
  }
  .linkish {
    text-align: left;
    border: 0;
    background: none;
    cursor: pointer;
    padding: 8px 0;
  }
</style>

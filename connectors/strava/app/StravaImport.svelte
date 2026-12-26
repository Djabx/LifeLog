<script lang="ts">
  import { lastError } from '@app/lib/server-errors';
  import { tagSources } from '@app/lib/state.svelte';
  import { onDestroy } from 'svelte';
  import { app, toast } from '@app/lib/state.svelte';
  import { db } from '@app/lib/db/client';
  import { fmtDate, t, tOr } from '@app/lib/i18n/index.svelte';
  import {
    buildMapping,
    defaultChoices,
    iconOfType,
    run,
    status,
    upload,
    type Choice,
    type Progress,
    type Summary,
  } from './io';

  /** Import of a Strava export: the zip goes to the server, which reads it; here, each type of activity gets its tile. */
  let { file, onclose }: { file: File; onclose: () => void } = $props();

  let id = $state('');
  let summary = $state<Summary | null>(null);
  let choices = $state<Record<string, Choice>>({});
  let keep = $state(true);
  let sent = $state(0);
  let error = $state('');
  let progress = $state<Progress | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;
  const cancel = new AbortController();
  onDestroy(() => {
    gone = true;
    cancel.abort();
    clearTimeout(timer);
  });

  $effect(() => {
    const f = file;
    void (async () => {
      try {
        const r = await upload(f, (x) => (sent = x), cancel.signal);
        if (gone) return;
        id = r.id;
        summary = r.summary;
        choices = defaultChoices(
          r.summary.types.map((x) => x.type),
          app.tiles,
        );
      } catch (e) {
        if (!gone) error = e instanceof Error ? e.message : String(e);
      }
    })();
  });

  const slotName = (sid: string, fallback: string) => tOr(`trace.slot.${sid}`, fallback);
  const chosen = $derived(Object.values(choices).filter((c) => c.kind !== 'skip').length);

  async function start() {
    try {
      const spans = new Map<string, boolean>();
      for (const c of Object.values(choices))
        if (c.kind === 'tile') spans.set(c.id, !!(await db.call('getTile', c.id))?.span);
      const mapping = buildMapping(choices, app.fields, (tid) => spans.get(tid) ?? false, slotName, t('strava.group'));
      await run(id, mapping, keep);
      progress = await status(id);
      poll();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  function poll() {
    timer = setTimeout(async () => {
      if (gone) return;
      try {
        progress = await status(id);
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        return;
      }
      if (progress.state === 'running' || progress.state === 'analyzed') return poll();
      if (progress.state === 'failed') void import('@app/lib/sync/client').then((m) => m.syncNow());
      if (progress.state === 'done') {
        toast(
          t('strava.done', {
            added: progress.added,
            updated: progress.updated,
            unchanged: progress.unchanged,
            skipped: progress.skipped,
          }),
          { icon: '🟧' },
          8000,
        );
        // The server wrote the entries: the next sync brings them here.
        void import('@app/lib/sync/client')
          .then((m) => m.syncNow())
          .then(() => tagSources())
          .catch(() => {
            /* offline: the next sync brings the entries */
          });
      }
    }, 800);
  }
</script>

<section class="strava" aria-label={t('strava.title')}>
  <h3>🟧 {t('strava.title')}</h3>
  {#if error}
    <p class="small danger">{error}</p>
    <button class="btn" onclick={onclose}>{t('common.close')}</button>
  {:else if progress}
    <progress max={progress.total || 1} value={progress.done}></progress>
    <p class="small muted">{t('strava.progress', { done: progress.done, total: progress.total })}</p>
    {#if progress.state === 'done' || progress.state === 'failed'}
      {#if progress.state === 'failed'}<p class="small danger">{lastError(progress.error)}</p>{/if}
      <p>
        {t('strava.done', {
          added: progress.added,
          updated: progress.updated,
          unchanged: progress.unchanged,
          skipped: progress.skipped,
        })}
      </p>
      {#if progress.unreadable}<p class="small muted">
          {t('strava.unreadable', { n: progress.unreadable })}
          {progress.unreadable_names.join(', ')}
        </p>{/if}
      {#if progress.files_dropped}<p class="small muted">{t('strava.dropped', { n: progress.files_dropped })}</p>{/if}
      <button class="btn primary" onclick={onclose}>{t('common.close')}</button>
    {/if}
  {:else if !summary}
    <progress max="1" value={sent}></progress>
    <p class="small muted">{t('strava.sending')}</p>
    <button class="btn" onclick={onclose}>{t('common.cancel')}</button>
  {:else}
    <p class="small muted">
      {t('strava.found', {
        n: summary.activities,
        files: summary.with_file,
      })}{#if summary.first && summary.last}{' · '}{fmtDate(Date.parse(summary.first))} → {fmtDate(
          Date.parse(summary.last),
        )}{/if}
    </p>
    <ul class="types">
      {#each summary.types as ty (ty.type)}
        {const c = $derived(choices[ty.type])}
        <li>
          <span aria-hidden="true">{iconOfType(ty.type)}</span> <b>{ty.type}</b>
          <span class="small muted">{t('strava.count', { n: ty.count, files: ty.with_file })}</span>
          <select
            aria-label={ty.type}
            value={c.kind === 'tile' ? c.id : c.kind}
            onchange={(e) => {
              const v = e.currentTarget.value;
              choices[ty.type] =
                v === 'skip'
                  ? { kind: 'skip' }
                  : v === 'new'
                    ? { kind: 'new', name: ty.type }
                    : { kind: 'tile', id: v };
            }}
          >
            <option value="new">{t('strava.new')}</option>
            <option value="skip">{t('strava.skip')}</option>
            {#each app.tiles.filter((x) => !x.archived_at || (c.kind === 'tile' && c.id === x.id)) as tr (tr.id)}<option
                value={tr.id}
              >
                {tr.icon ?? ''}
                {tr.name}
              </option>{/each}
          </select>
          {#if c.kind === 'new'}<input
              type="text"
              bind:value={c.name}
              maxlength="80"
              aria-label={t('trace.newNameLabel')}
            />{/if}
        </li>
      {/each}
    </ul>
    <label class="check"><input type="checkbox" bind:checked={keep} /> {t('strava.keep')}</label>
    <p class="small muted">{t('strava.help')}</p>
    <div class="row">
      <button class="btn primary" disabled={!chosen} onclick={start}>{t('strava.import')}</button>
      <button class="btn" onclick={onclose}>{t('common.cancel')}</button>
    </div>
  {/if}
</section>

<style>
  .strava {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .types {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .types li {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--border, #eee);
  }
  progress {
    width: 100%;
  }
</style>

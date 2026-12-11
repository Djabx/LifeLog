<script lang="ts">
  import { app, toast } from '../../lib/state.svelte';
  import { db } from '../../lib/db/client';
  import { attachAll, readFile } from '../../lib/attach';
  import { fmtDateTime, fmtNumber, humanDuration, t, tOr } from '../../lib/i18n/index.svelte';
  import { newTracker } from '@connectors/health/app/plan';
  import { gunzip } from '../../lib/io/fit';
  import {
    matchTraceFields,
    readTraceFile,
    TRACE_SLOTS,
    traceItems,
    type FieldTarget,
    type TraceFileInfo,
    type TraceSlot,
  } from '../../lib/io/trace-import';
  import type { Key } from '../../lib/i18n/fr';

  /**
   * Import of GPX / TCX / FIT files (a Komoot or Strava export, a watch, an app): one entry per file,
   * the file attached to it so its route can be viewed. Everything is read on this device.
   */
  let { files, onclose }: { files: File[]; onclose: () => void } = $props();

  let infos = $state<TraceFileInfo[]>([]);
  let unreadable = $state<string[]>([]);
  let loading = $state(true);
  let busy = $state(false);
  /** An existing tracker, or '' for a new one. */
  let target = $state('');
  let newName = $state(t('trace.newName'));
  const bytesOf = new Map<string, File>();

  /** For an existing tracker: which of its fields take which value. */
  const mapping = $derived(matchTraceFields(target ? app.fields.filter((f) => f.tracker_id === target) : []));
  const mapped = $derived(TRACE_SLOTS.map((s) => ({ s, field: app.fields.find((f) => f.id === mapping[s.id]?.id) })));
  const sorted = $derived([...infos].sort((a, b) => a.start - b.start));
  const NAME = /course|run|sortie|rando|v[ée]lo|marche|trace|trail|bike|hike/i;

  $effect(() => {
    const list = files;
    void (async () => {
      const ok: TraceFileInfo[] = [];
      const bad: string[] = [];
      const seen = new Set<string>();
      for (const f of list) {
        try {
          const info = await readTraceFile(f.name, new Uint8Array(await f.arrayBuffer()), f.lastModified);
          if (seen.has(info.uid)) continue; // the same file twice
          seen.add(info.uid);
          bytesOf.set(info.uid, f);
          ok.push(info);
        } catch {
          bad.push(f.name);
        }
      }
      infos = ok;
      unreadable = bad;
      target = app.trackers.find((x) => NAME.test(x.name))?.id ?? '';
      loading = false;
    })();
  });

  const slotName = (id: string, fallback: string) => tOr(`trace.slot.${id}`, fallback);

  async function run() {
    busy = true;
    try {
      let trackerId = target;
      let fields: Record<TraceSlot, FieldTarget | null>;
      if (!trackerId) {
        const spec = newTracker('workout:HKWorkoutActivityTypeRunning', newName.trim() || t('trace.newName'));
        spec.tracker.icon = '🗺️';
        const saved = await db.write(
          'saveTracker',
          spec.tracker,
          TRACE_SLOTS.map((s) => ({ name: slotName(s.id, s.name), unit: s.unit })),
        );
        trackerId = saved.id;
        const created = await db.call('listFields', saved.id);
        const one = (i: number) => (created[i] ? { id: created[i].id, factor: 1 } : null);
        fields = { distance: one(0), duration: one(1), ascent: one(2) };
      } else {
        fields = mapping;
      }
      const span = !!(await db.call('getTracker', trackerId))?.span;
      const items = await traceItems(trackerId, sorted, fields, span);
      const result = await db.write('importTraces', trackerId, items);
      const byId = new Map(sorted.map((f, i) => [items[i].id, f]));
      for (const r of result) {
        // An entry already there keeps the files it has (the person may have removed one).
        if (r.status !== 'added' && r.status !== 'updated') continue;
        const info = byId.get(r.id);
        const file = info && bytesOf.get(info.uid);
        if (!file || !info) continue;
        // A compressed trace is attached inflated (inflated again here, rather than kept in memory for the whole list).
        const toAttach = info.gz
          ? new File([(await gunzip(new Uint8Array(await file.arrayBuffer()))) as unknown as BlobPart], info.name)
          : file;
        await attachAll(r.id, [await readFile(toAttach)]);
      }
      const n = (s: string) => result.filter((r) => r.status === s).length;
      toast(
        t('trace.done', { added: n('added'), updated: n('updated'), unchanged: n('unchanged'), skipped: n('skipped') }),
        { icon: '🗺️' },
        8000,
      );
      onclose();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), {}, 8000);
    } finally {
      busy = false;
    }
  }
</script>

<section class="gpx" aria-label={t('trace.title')}>
  <h3>🗺️ {t('trace.title')}</h3>
  {#if loading}
    <p class="muted">{t('trace.reading', { n: files.length })}</p>
  {:else}
    {#if unreadable.length}
      <p class="small danger">{t('trace.unreadable', { n: unreadable.length })} {unreadable.join(', ')}</p>
    {/if}
    {#if infos.length}
      <label class="field">
        <span>{t('trace.target')}</span>
        <select bind:value={target}>
          <option value="">{t('trace.new')}</option>
          {#each app.trackers as tr (tr.id)}<option value={tr.id}>{tr.icon ?? ''} {tr.name}</option>{/each}
        </select>
      </label>
      {#if target}
        <ul class="small muted map">
          {#each mapped as m (m.s.id)}
            <li>{slotName(m.s.id, m.s.name)} → {m.field ? m.field.name : t('trace.notKept')}</li>
          {/each}
        </ul>
      {:else}
        <label class="field">
          <span>{t('trace.newNameLabel')}</span><input type="text" bind:value={newName} maxlength="80" />
        </label>
      {/if}
      <ul class="list">
        {#each sorted as f (f.uid)}
          <li>
            <b>{f.title ?? f.name}</b>
            <span class="small muted">
              {fmtDateTime(f.start)}{f.guessed ? ` (${t('trace.guessed')})` : ''} · {fmtNumber(f.distanceKm, 1)}
              {t('track.km')}{#if f.minutes != null}{' · '}{humanDuration(0, f.minutes * 60000)}{/if}
            </span>
          </li>
        {/each}
      </ul>
      <p class="small muted">{t('trace.help')}</p>
      <div class="row">
        <button class="btn primary" disabled={busy} onclick={run}>{t('trace.import', { n: infos.length })}</button>
        <button class="btn" disabled={busy} onclick={onclose}>{t('common.cancel')}</button>
      </div>
    {:else}
      <p>{t('trace.none')}</p>
      <button class="btn" onclick={onclose}>{t('common.close')}</button>
    {/if}
  {/if}
</section>

<style>
  .map {
    margin: 0;
    padding-left: 16px;
  }
  .gpx {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .list {
    max-height: 40vh;
    overflow: auto;
    padding: 0;
    list-style: none;
    margin: 0;
  }
  .list li {
    display: flex;
    flex-direction: column;
    padding: 6px 0;
    border-bottom: 1px solid var(--border, #eee);
  }
</style>

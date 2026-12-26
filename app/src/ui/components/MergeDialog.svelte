<script lang="ts">
  import { app } from '../../lib/state.svelte';
  import { db } from '../../lib/db/client';
  import { t } from '../../lib/i18n/index.svelte';
  import { unitFactor } from '../../lib/domain/units';
  import { suggestMapping, type FieldTarget, type MergePreviewSource } from '../../lib/domain/merge';

  let {
    ids,
    onmerge,
    onclose,
  }: {
    ids: string[];
    onmerge: (target: string, sources: { id: string; fields: Record<string, FieldTarget> }[]) => void;
    onclose: () => void;
  } = $props();
  let dialog = $state<HTMLDialogElement>();
  $effect(() => {
    dialog?.showModal();
  });

  const tiles = $derived(ids.map((id) => app.tiles.find((x) => x.id === id)).filter((x) => !!x));
  const fieldsOf = (id: string) => app.fields.filter((f) => f.tile_id === id);
  // The first ticked tile survives, unless the person picks another.
  let target = $state('');
  $effect.pre(() => {
    if (!ids.includes(target)) target = ids[0];
  });
  let maps = $state<Record<string, Record<string, FieldTarget>>>({});
  let preview = $state<MergePreviewSource[]>([]);
  const sources = $derived(ids.filter((id) => id !== target));

  $effect(() => {
    const tg = target;
    const src = sources;
    const next: Record<string, Record<string, FieldTarget>> = {};
    for (const id of src) next[id] = suggestMapping(fieldsOf(id), fieldsOf(tg));
    maps = next;
    void db.call('previewMerge', tg, src).then((p) => (preview = p));
  });
  const infoOf = (id: string) => preview.find((p) => p.id === id);
  const nameOf = (id: string) => app.tiles.find((x) => x.id === id)?.name ?? '';
  function go() {
    onmerge(
      target,
      sources.map((id) => ({ id, fields: $state.snapshot(maps[id] ?? {}) })),
    );
    dialog?.close();
  }
  function noteFor(f: { unit: string | null }, to: FieldTarget | undefined): { text: string; warn: boolean } | null {
    const dest = to ? fieldsOf(target).find((x) => x.id === to) : null;
    if (!dest || !f.unit || !dest.unit) return null;
    const k = unitFactor(f.unit, dest.unit);
    if (k === null) return { text: t('merge.unitMismatch', { from: f.unit, to: dest.unit }), warn: true };
    return k === 1 ? null : { text: t('merge.unitConvert', { from: f.unit, to: dest.unit }), warn: false };
  }
  const pickValue = (e: Event): FieldTarget => {
    const v = (e.currentTarget as HTMLSelectElement).value;
    return v === '' ? null : v;
  };
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="merge-title">
  <div class="dialog-body">
    <h2 id="merge-title" style="margin-top:0">🔀 {t('merge.title', { n: ids.length })}</h2>
    <p class="small muted">{t('merge.help')}</p>
    <fieldset class="targets">
      <legend>{t('merge.target')}</legend>
      {#each tiles as tr (tr.id)}
        <label class="opt">
          <input type="radio" name="merge-target" value={tr.id} bind:group={target} />
          <span aria-hidden="true">{tr.icon ?? '•'}</span>
          {tr.name}
        </label>
      {/each}
    </fieldset>
    {#each sources as id (id)}
      {const info = $derived(infoOf(id))}
      <section class="src card">
        <h3>{nameOf(id)} → {nameOf(target)}</h3>
        {#if info}
          <p class="small">
            {t('merge.count', { n: info.entries - info.duplicates })}{#if info.duplicates}
              · {t('merge.dups', { n: info.duplicates })}{/if}
          </p>
        {/if}
        {#each fieldsOf(id) as f (f.id)}
          <label class="map">
            <span>{f.name}{f.unit ? ` (${f.unit})` : ''}</span>
            <select
              value={maps[id]?.[f.id] ?? ''}
              onchange={(e) => (maps[id] = { ...maps[id], [f.id]: pickValue(e) })}
              aria-label={t('merge.field', { name: f.name })}
            >
              {#each fieldsOf(target) as tf (tf.id)}<option value={tf.id}>
                  {tf.name}{tf.unit ? ` (${tf.unit})` : ''}
                </option>{/each}
              <option value="new">＋ {t('merge.newField')}</option>
              <option value="">✕ {t('merge.ignore')}</option>
            </select>
          </label>
          {const note = $derived(noteFor(f, maps[id]?.[f.id]))}
          {#if note}<p class={['small note', { warn: note.warn }]} role="note">{note.text}</p>{/if}
        {/each}
      </section>
    {/each}
    <p class="small muted">{t('merge.next')}</p>
    <div class="row">
      <button type="button" class="btn primary" onclick={go}>{t('merge.go')}</button>
      <button type="button" class="btn" onclick={() => dialog?.close()}>{t('common.cancel')}</button>
    </div>
  </div>
</dialog>

<style>
  .targets {
    border: 0;
    padding: 0;
    margin: 0 0 12px;
  }
  .opt {
    display: block;
    padding: 6px 0;
    font-weight: 700;
  }
  .src {
    padding: 10px 12px;
    margin: 10px 0;
  }
  .src h3 {
    margin: 0 0 4px;
    font-size: 1rem;
  }
  .map {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding: 4px 0;
  }
  .note {
    margin: 0 0 4px;
    color: var(--muted);
    text-align: right;
  }
  .note.warn {
    color: #b3261e;
    font-weight: 700;
  }
  .row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 12px;
  }
</style>

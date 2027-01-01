<script lang="ts">
  import { lastError } from '@app/lib/server-errors';
  import { tagSources } from '@app/lib/state.svelte';
  import { onDestroy } from 'svelte';
  import { app, toast } from '@app/lib/state.svelte';
  import { db } from '@app/lib/db/client';
  import { fmtDate, fmtNumber, t, tOr } from '@app/lib/i18n/index.svelte';
  import {
    run as runImport,
    status,
    upload,
    type MappingEntry,
    type Progress,
    type Scan,
    type TypeSummary,
  } from './server';
  import { KNOWN, humanize, iconOf, kindOfKey, slotsOf, type Aggregation } from './catalog';
  import { unitLabel } from '@app/lib/templates';
  import { META_KEY, defaultRule, fits, keepFitting, matchFields, readRules, type Rule, type Rules } from './plan';
  import type { Key } from '@app/lib/i18n/fr';

  /**
   * Import from the Apple Health app (`export.zip`). The export can weigh gigabytes: it is sent
   * to the server, which lists what it holds; the person chooses what goes where, then the server
   * writes the entries in the background while this screen shows how far it got.
   */
  type Step = 'busy' | 'choose' | 'running' | 'done';
  let { file, onclose }: { file: File; onclose: () => void } = $props();
  let step = $state<Step>('busy');
  let progress = $state(0);
  let busyText = $state('');
  let started = false;
  let id = '';
  let scan = $state<Scan | null>(null);
  let selected = $state<Record<string, boolean>>({});
  let rules = $state<Rules>({});
  let open = $state<string | null>(null);
  let sources = $state<string[]>([]);
  let from = $state('');
  let to = $state('');
  let restoreErased = $state(false);
  let result = $state<Progress | null>(null);
  const cancel = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;
  onDestroy(() => {
    gone = true;
    cancel.abort();
    clearTimeout(timer);
  });

  const label = (key: string) => (KNOWN[key] ? t(`health.type.${KNOWN[key]}` as Key) : humanize(key));
  const kindText = (key: string) => t(`health.kind.${kindOfKey(key)}` as Key);
  const slotName = (sid: string, fallback: string) => tOr(`health.slot.${sid}`, fallback);
  const fieldsOf = (tid: string | null) => (tid ? app.fields.filter((f) => f.tile_id === tid) : []);
  const rawUnit = (key: string) => scan?.types.find((x) => x.key === key)?.unit ?? '';
  const tileOf = (key: string) => app.tiles.find((x) => x.id === rules[key]?.tile);

  /** A first guess for each type: the remembered choice, else a tile of the same name, else a new one. */
  function suggest(key: string, remembered: Rules): Rule {
    const r = remembered[key];
    if (r && (r.tile === null || app.tiles.some((x) => x.id === r.tile))) {
      return {
        ...defaultRule(key),
        ...r,
        fields: r.tile ? keepFitting(key, rawUnit(key), r.fields, fieldsOf(r.tile)) : {},
      };
    }
    const same = app.tiles.find((x) => x.name.trim().toLowerCase() === label(key).toLowerCase());
    const rule = defaultRule(key);
    return same ? { ...rule, tile: same.id, fields: matchFields(key, fieldsOf(same.id), rawUnit(key)) } : rule;
  }

  function setTile(key: string, tid: string) {
    const tile = tid || null;
    rules[key] = { ...rules[key], tile, fields: tile ? matchFields(key, fieldsOf(tile), rawUnit(key)) : {} };
  }

  /** The file comes from the import zone in Settings, which already told what it is. */
  $effect(() => {
    if (started) return;
    started = true;
    void start();
  });

  async function start() {
    step = 'busy';
    busyText = t('health.sending');
    progress = 0;
    try {
      const r = await upload(file, (f) => (progress = f), cancel.signal);
      if (gone) return;
      id = r.id;
      scan = r.scan;
      const remembered = readRules(await db.call('getMeta', META_KEY));
      selected = {};
      rules = {};
      for (const ty of scan.types) {
        rules[ty.key] = suggest(ty.key, remembered);
        selected[ty.key] = !!remembered[ty.key];
      }
      step = 'choose';
    } catch (err) {
      if (!gone) fail(err);
    }
  }

  function fail(err: unknown) {
    toast(err instanceof Error ? err.message : String(err), {}, 8000);
    onclose();
  }

  function setAll(on: boolean) {
    for (const ty of scan?.types ?? []) selected[ty.key] = on;
  }

  const chosen = $derived(scan ? scan.types.filter((ty) => selected[ty.key]) : []);

  async function run() {
    try {
      const mapping: Record<string, MappingEntry> = {};
      for (const ty of chosen) {
        const rule = rules[ty.key];
        const sleep = kindOfKey(ty.key) === 'sleep';
        if (rule.tile) {
          const span = !!(await db.call('getTile', rule.tile))?.span;
          mapping[ty.key] = { tile_id: rule.tile, fields: rule.fields, aggregation: rule.aggregation, span };
        } else {
          mapping[ty.key] = {
            create: {
              name: label(ty.key),
              icon: iconOf(ty.key),
              group: t('health.group'),
              fields: slotsOf(ty.key).map((s) => ({
                slot: s.id,
                name: s.id === 'value' ? label(ty.key) : slotName(s.id, s.name),
                unit: s.unit,
              })),
            },
            aggregation: rule.aggregation,
            span: sleep,
          };
        }
      }
      await runImport(id, {
        mapping,
        filter: { from: from || undefined, to: to || undefined, sources },
        restore_erased: restoreErased || undefined,
      });
      step = 'running';
      busyText = t('health.importing');
      progress = 0;
      poll();
    } catch (err) {
      // not accepted: the upload and the choices stay, the user can adjust and retry
      toast(err instanceof Error ? err.message : String(err), {}, 8000);
    }
  }

  let failures = 0;

  function poll() {
    timer = setTimeout(async () => {
      if (gone) return;
      try {
        const p = await status(id);
        failures = 0;
        result = p;
        progress = p.phase === 'writing' && p.total ? p.done / p.total : 0;
        if (p.state === 'running' || p.state === 'analyzed') return poll();
        if (p.state === 'failed') {
          // What it wrote before it stopped, new tiles included: a second import must find them.
          void import('@app/lib/sync/client').then((m) => m.syncNow());
          return fail(new Error(lastError(p.error) ?? ''));
        }
        await finish(p);
      } catch (err) {
        // a single network hiccup must not hide a job that keeps running on the server
        if (gone) return;
        if (++failures < 4) return poll();
        fail(err);
      }
    }, 800);
  }

  /** The entries are on the server: remember where each type went, and bring them here. */
  async function finish(p: Progress) {
    const remembered = readRules(await db.call('getMeta', META_KEY));
    for (const ty of chosen) {
      const rule = rules[ty.key];
      const made = p.created.find((c) => c.key === ty.key);
      remembered[ty.key] = made
        ? { tile: made.tile_id, aggregation: rule.aggregation, fields: made.fields }
        : { tile: rule.tile, aggregation: rule.aggregation, fields: rule.fields };
    }
    await db.write('setMeta', META_KEY, JSON.stringify(remembered));
    step = 'done';
    toast(t('health.done', { n: p.added }), { icon: '❤️' }, 8000);
    try {
      await (await import('@app/lib/sync/client')).syncNow();
    } catch {
      /* offline: the next sync brings the entries */
    }
    try {
      await tagSources();
    } catch {
      /* the next import groups them */
    }
  }

  function reset() {
    onclose();
  }

  const aggregations: Aggregation[] = ['each', 'day-sum', 'day-avg'];
  const volume = (ty: TypeSummary) => kindOfKey(ty.key) === 'quantity' || kindOfKey(ty.key) === 'category';
  const period = (ty: TypeSummary) => `${fmtDate(ty.first)} → ${fmtDate(ty.last)}`;
</script>

<div class="health" role="group" aria-label={t('health.title')}>
  {#if step === 'busy' || step === 'running'}
    <p><b>{busyText}</b></p>
    <progress max="1" value={progress} aria-label={busyText}></progress>
    {#if step === 'running' && result}<p class="small muted">
        {t('health.progress', { done: fmtNumber(result.done, 0), total: fmtNumber(result.total, 0) })}
      </p>{/if}
    {#if step === 'busy'}<p><button class="btn small" onclick={reset}>{t('common.cancel')}</button></p>{/if}
  {:else if step === 'choose' && scan}
    <p class="small"><b>{file.name}</b> · {fmtNumber(scan.total, 0)} {t('health.elements')}</p>
    {#if scan.sources.length > 1}
      <p class="small muted">{t('health.sources')}</p>
      <div class="chips" role="group" aria-label={t('health.sources')}>
        {#each scan.sources as s (s)}
          <button
            class={['chip', 'origin', { off: sources.length > 0 && !sources.includes(s) }]}
            aria-pressed={sources.length === 0 || sources.includes(s)}
            onclick={() =>
              (sources =
                sources.length === 0
                  ? scan!.sources.filter((x) => x !== s)
                  : sources.includes(s)
                    ? sources.filter((x) => x !== s)
                    : [...sources, s].length === scan!.sources.length
                      ? []
                      : [...sources, s])}
          >
            {s}
          </button>
        {/each}
      </div>
    {/if}
    <div class="row dates">
      <label class="small">{t('health.from')} <input type="date" bind:value={from} /></label>
      <label class="small">{t('health.to')} <input type="date" bind:value={to} /></label>
    </div>
    <label class="small restore">
      <input type="checkbox" bind:checked={restoreErased} />
      {t('health.restoreErased')}
    </label>
    <p class="small muted">{t('health.restoreErasedHelp')}</p>
    <h3>{t('health.choose')}</h3>
    <div class="row all">
      <button class="btn small" onclick={() => setAll(true)}>{t('health.selectAll')}</button>
      <button class="btn small" onclick={() => setAll(false)}>{t('health.selectNone')}</button>
    </div>
    <ul class="types">
      {#each scan.types as ty (ty.key)}
        <li class="card type">
          <div class="row">
            <input type="checkbox" id={`h-${ty.key}`} bind:checked={selected[ty.key]} aria-label={label(ty.key)} />
            <div class="grow">
              <label for={`h-${ty.key}`}><b>{label(ty.key)}</b></label>
              <div class="small muted">{fmtNumber(ty.count, 0)} · {kindText(ty.key)} · {period(ty)}</div>
            </div>
            <button
              class="btn small"
              aria-expanded={open === ty.key}
              onclick={() => (open = open === ty.key ? null : ty.key)}
            >
              {rules[ty.key].tile ? (tileOf(ty.key)?.name ?? '') : t('health.dest.new')} ▾
            </button>
          </div>
          {#if open === ty.key}
            <div class="detail">
              <label class="field">
                <span>{t('health.dest')}</span>
                <select value={rules[ty.key].tile ?? ''} onchange={(e) => setTile(ty.key, e.currentTarget.value)}>
                  <option value="">{t('health.dest.new')}</option>
                  {#each app.tiles as tr (tr.id)}
                    <option value={tr.id}>{tr.icon ?? ''} {tr.name}</option>
                  {/each}
                </select>
              </label>
              {#if rules[ty.key].tile}
                {#each slotsOf(ty.key) as slot (slot.id)}
                  <label class="field">
                    <span>{slotName(slot.id, slot.name)}{slot.unit ? ` (${unitLabel(slot.unit)})` : ''}</span>
                    <select bind:value={rules[ty.key].fields[slot.id]}>
                      <option value={null}>{t('health.field.none')}</option>
                      {#each fieldsOf(rules[ty.key].tile).filter( (f) => fits({ unit: slot.unit ?? ty.unit }, f) ) as f (f.id)}
                        <option value={f.id}>{f.name}{f.unit ? ` (${unitLabel(f.unit)})` : ''}</option>
                      {/each}
                    </select>
                  </label>
                {/each}
              {:else if slotsOf(ty.key).length}
                <p class="small muted">
                  {t('health.field.created', {
                    names: slotsOf(ty.key)
                      .map((s) => (s.id === 'value' ? label(ty.key) : slotName(s.id, s.name)))
                      .join(', '),
                  })}
                </p>
              {/if}
              {#if kindOfKey(ty.key) === 'quantity'}
                <label class="field">
                  <span>{t('health.agg')}</span>
                  <select bind:value={rules[ty.key].aggregation}>
                    {#each aggregations as a (a)}
                      <option value={a}>{t(`health.agg.${a}` as Key)}</option>
                    {/each}
                  </select>
                </label>
              {/if}
              {#if volume(ty) && ty.unit}<p class="small muted">{t('health.unit', { unit: ty.unit })}</p>{/if}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
    <div class="row actions">
      <button class="btn" onclick={reset}>{t('common.back')}</button>
      <button class="btn primary" disabled={!chosen.length} onclick={run}>
        {t('health.importChosen', { n: chosen.length })}
      </button>
    </div>
  {:else}
    <p class="banner">❤️ {t('health.done', { n: result?.added ?? 0 })}</p>
    {#if result?.ignored}<p class="small muted">{t('health.ignored', { n: result.ignored })}</p>{/if}
    <p class="small muted">{t('health.doneHelp')}</p>
    <button class="btn" onclick={reset}>{t('common.close')}</button>
  {/if}
</div>

<style>
  .types {
    list-style: none;
    padding: 0;
    margin: 0;
    display: grid;
    gap: 8px;
  }
  .type {
    padding: 12px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .detail {
    display: grid;
    gap: 8px;
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid var(--border);
  }
  .field {
    display: grid;
    gap: 2px;
  }
  .dates {
    align-items: flex-start;
    gap: 12px;
    flex-wrap: wrap;
    margin-top: 8px;
  }
  .dates label {
    display: grid;
    gap: 4px;
    flex: 1 1 140px;
    min-width: 0;
  }
  .dates input {
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
    -webkit-appearance: none;
    appearance: none;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .all {
    gap: 8px;
    margin-bottom: 8px;
  }
  .actions {
    justify-content: flex-end;
    margin-top: 12px;
  }
  progress {
    inline-size: 100%;
  }
  h3 {
    font-size: 1rem;
    margin: 16px 0 8px;
  }
</style>

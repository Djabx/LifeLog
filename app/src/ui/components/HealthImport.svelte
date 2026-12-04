<script lang="ts">
  import { app, toast } from '../../lib/state.svelte';
  import { db } from '../../lib/db/client';
  import { fmtDate, fmtDateTime, fmtNumber, fmtTime, t } from '../../lib/i18n/index.svelte';
  import { HealthFileError, readHealthFile } from '../../lib/io/health';
  import { Scanner, Collector, type HealthEntry, type TypeSummary } from '../../lib/health/collect';
  import { KNOWN, humanize, kindOfKey, slotsOf, type Aggregation } from '../../lib/health/catalog';
  import { META_KEY, defaultRule, healthItems, matchFields, newTracker, readRules, type HealthImportSummary, type HealthItem, type Rule, type Rules } from '../../lib/health/plan';
  import type { Key } from '../../lib/i18n/fr';

  /**
   * Import from the Apple Health app (`export.zip`). Everything is read on this device: the
   * file is scanned once to list what it holds, the person chooses what goes where, then a
   * preview says what would change before anything is written.
   */
  type Step = 'pick' | 'busy' | 'choose' | 'preview' | 'done';
  let step = $state<Step>('pick');
  let progress = $state(0);
  let busyText = $state('');
  let file = $state<File | null>(null);
  let scan = $state<{ total: number; sources: string[]; types: TypeSummary[] } | null>(null);
  let selected = $state<Record<string, boolean>>({});
  let rules = $state<Rules>({});
  let open = $state<string | null>(null);
  let sources = $state<string[]>([]);
  let from = $state('');
  let to = $state('');
  let abort: AbortController | null = null;

  interface Planned {
    key: string;
    summary: HealthImportSummary;
    ignored: number;
    sample: HealthEntry[];
    items: HealthItem[];
    tracker: string | null;
  }
  let planned = $state<Planned[]>([]);
  let totals = $state<HealthImportSummary>({ added: 0, updated: 0, unchanged: 0, skipped: 0 });

  const label = (key: string) => (KNOWN[key] ? t(`health.type.${KNOWN[key]}` as Key) : humanize(key));
  const kindText = (key: string) => t(`health.kind.${kindOfKey(key)}` as Key);
  const slotName = (id: string, fallback: string) => {
    const k = `health.slot.${id}` as Key;
    const v = t(k);
    return v === k ? fallback : v;
  };
  const fieldsOf = (id: string | null) => (id ? app.fields.filter((f) => f.tracker_id === id) : []);
  const trackerOf = (key: string) => app.trackers.find((x) => x.id === rules[key]?.tracker);

  /** A first guess for each type: the remembered choice, else a tracker of the same name, else a new one. */
  function suggest(key: string, remembered: Rules): Rule {
    const r = remembered[key];
    if (r && (r.tracker === null || app.trackers.some((x) => x.id === r.tracker))) {
      return { ...defaultRule(key), ...r, fields: r.tracker ? r.fields : {} };
    }
    const same = app.trackers.find((x) => x.name.trim().toLowerCase() === label(key).toLowerCase());
    const rule = defaultRule(key);
    return same ? { ...rule, tracker: same.id, fields: matchFields(key, fieldsOf(same.id)) } : rule;
  }

  function setTracker(key: string, id: string) {
    const tracker = id || null;
    rules[key] = { ...rules[key], tracker, fields: tracker ? matchFields(key, fieldsOf(tracker)) : {} };
  }

  async function pick(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    file = f;
    abort = new AbortController();
    step = 'busy';
    busyText = t('health.scanning');
    progress = 0;
    try {
      const s = new Scanner();
      await readHealthFile(f, s.record, s.workout, (p) => (progress = p), abort.signal);
      scan = s.result();
      const remembered = readRules(await db.call('getMeta', META_KEY));
      selected = {};
      rules = {};
      for (const ty of scan.types) {
        rules[ty.key] = suggest(ty.key, remembered);
        selected[ty.key] = !!remembered[ty.key];
      }
      sources = [];
      from = '';
      to = '';
      step = 'choose';
    } catch (err) {
      fail(err);
    }
  }

  function fail(err: unknown) {
    step = file && scan ? 'choose' : 'pick';
    if ((err as { name?: string })?.name === 'AbortError') return;
    if (err instanceof HealthFileError) toast(t(err.code === 'notZip' ? 'health.err.notZip' : 'health.err.noExport'), {}, 8000);
    else toast(err instanceof Error ? err.message : String(err), {}, 8000);
  }

  function setAll(on: boolean) {
    for (const ty of scan?.types ?? []) selected[ty.key] = on;
  }

  const chosen = $derived(scan ? scan.types.filter((ty) => selected[ty.key]) : []);

  async function preview() {
    if (!file) return;
    abort = new AbortController();
    step = 'busy';
    busyText = t('health.reading');
    progress = 0;
    try {
      const col = new Collector(new Set(chosen.map((c) => c.key)), { from: from || undefined, to: to || undefined, sources });
      await readHealthFile(file, col.record, col.workout, (p) => (progress = p), abort.signal);
      const out: Planned[] = [];
      const sum: HealthImportSummary = { added: 0, updated: 0, unchanged: 0, skipped: 0 };
      for (const ty of chosen) {
        const rule = rules[ty.key];
        const { entries, ignored } = col.entries(ty.key, rule.aggregation);
        const tracker = rule.tracker;
        const span = !!app.trackers.find((x) => x.id === tracker)?.span || (tracker === null && kindOfKey(ty.key) === 'sleep');
        let items: HealthItem[] = [];
        let summary: HealthImportSummary = { added: entries.length, updated: 0, unchanged: 0, skipped: 0 };
        if (tracker) {
          items = await healthItems(tracker, ty.key, entries, rule.fields, span);
          summary = await db.call('importHealth', tracker, items, true);
        }
        for (const k of Object.keys(sum) as (keyof HealthImportSummary)[]) sum[k] += summary[k];
        out.push({ key: ty.key, summary, ignored, sample: entries.slice(-2).reverse(), items, tracker });
      }
      planned = out;
      totals = sum;
      step = 'preview';
    } catch (err) {
      fail(err);
    }
  }

  async function run() {
    if (!file) return;
    abort = new AbortController();
    step = 'busy';
    busyText = t('health.importing');
    progress = 0;
    try {
      const col = new Collector(new Set(chosen.map((c) => c.key)), { from: from || undefined, to: to || undefined, sources });
      await readHealthFile(file, col.record, col.workout, (p) => (progress = p * 0.5), abort.signal);
      const remembered = readRules(await db.call('getMeta', META_KEY));
      const sum: HealthImportSummary = { added: 0, updated: 0, unchanged: 0, skipped: 0 };
      let done = 0;
      for (const ty of chosen) {
        const rule = rules[ty.key];
        let trackerId = rule.tracker;
        let fieldMap = rule.fields;
        if (!trackerId) {
          const spec = newTracker(ty.key, label(ty.key), (id, f) => (id === 'value' ? label(ty.key) : slotName(id, f)), t('health.group'));
          const saved = await db.write('saveTracker', spec.tracker, spec.fields);
          trackerId = saved.id;
          const created = await db.call('listFields', saved.id);
          fieldMap = Object.fromEntries(slotsOf(ty.key).map((s, i) => [s.id, created[i]?.id ?? null]));
        }
        const { entries } = col.entries(ty.key, rule.aggregation);
        const span = !!(await db.call('getTracker', trackerId))?.span;
        const items = await healthItems(trackerId, ty.key, entries, fieldMap, span);
        const s = await db.write('importHealth', trackerId, items);
        for (const k of Object.keys(sum) as (keyof HealthImportSummary)[]) sum[k] += s[k];
        remembered[ty.key] = { tracker: trackerId, aggregation: rule.aggregation, fields: fieldMap };
        progress = 0.5 + (++done / chosen.length) * 0.5;
      }
      await db.write('setMeta', META_KEY, JSON.stringify(remembered));
      totals = sum;
      step = 'done';
      toast(t('health.done', { n: sum.added }), { icon: '❤️' }, 8000);
    } catch (err) {
      fail(err);
    }
  }

  function reset() {
    abort?.abort();
    step = 'pick';
    scan = null;
    file = null;
    planned = [];
  }

  const aggregations: Aggregation[] = ['each', 'day-sum', 'day-avg'];
  const volume = (ty: TypeSummary) => kindOfKey(ty.key) === 'quantity' || kindOfKey(ty.key) === 'category';
  const period = (ty: TypeSummary) => `${fmtDate(ty.first)} → ${fmtDate(ty.last)}`;
</script>

<div class="health" role="group" aria-label={t('health.title')}>
  {#if step === 'pick'}
    <p class="small muted">{t('health.help')}</p>
    <label class="drop">
      <span aria-hidden="true">📦</span>
      <b>{t('health.pick')}</b>
      <span class="small muted">{t('health.local')}</span>
      <input type="file" accept=".zip,.xml,application/zip,text/xml" onchange={pick} aria-label={t('health.pick')} />
    </label>
  {:else if step === 'busy'}
    <p><b>{busyText}</b></p>
    <progress max="1" value={progress} aria-label={busyText}></progress>
    <p><button class="btn small" onclick={reset}>{t('common.cancel')}</button></p>
  {:else if step === 'choose' && scan}
    <p class="small"><b>{file?.name}</b> · {fmtNumber(scan.total, 0)} {t('health.elements')}</p>
    {#if scan.sources.length > 1}
      <p class="small muted">{t('health.sources')}</p>
      <div class="chips" role="group" aria-label={t('health.sources')}>
        {#each scan.sources as s (s)}
          <button class="origin" class:off={sources.length > 0 && !sources.includes(s)} aria-pressed={sources.length === 0 || sources.includes(s)}
            onclick={() => (sources = sources.length === 0 ? scan!.sources.filter((x) => x !== s) : sources.includes(s) ? sources.filter((x) => x !== s) : [...sources, s].length === scan!.sources.length ? [] : [...sources, s])}>{s}</button>
        {/each}
      </div>
    {/if}
    <div class="row dates">
      <label class="small">{t('health.from')} <input type="date" bind:value={from} /></label>
      <label class="small">{t('health.to')} <input type="date" bind:value={to} /></label>
    </div>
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
            <button class="btn small" aria-expanded={open === ty.key} onclick={() => (open = open === ty.key ? null : ty.key)}>
              {rules[ty.key].tracker ? (trackerOf(ty.key)?.name ?? '') : t('health.dest.new')} ▾
            </button>
          </div>
          {#if open === ty.key}
            <div class="detail">
              <label class="field">
                <span>{t('health.dest')}</span>
                <select value={rules[ty.key].tracker ?? ''} onchange={(e) => setTracker(ty.key, e.currentTarget.value)}>
                  <option value="">{t('health.dest.new')}</option>
                  {#each app.trackers as tr (tr.id)}
                    <option value={tr.id}>{tr.icon ?? ''} {tr.name}</option>
                  {/each}
                </select>
              </label>
              {#if rules[ty.key].tracker}
                {#each slotsOf(ty.key) as slot (slot.id)}
                  <label class="field">
                    <span>{slotName(slot.id, slot.name)}{slot.unit ? ` (${slot.unit})` : ''}</span>
                    <select bind:value={rules[ty.key].fields[slot.id]}>
                      <option value={null}>{t('health.field.none')}</option>
                      {#each fieldsOf(rules[ty.key].tracker) as f (f.id)}
                        <option value={f.id}>{f.name}{f.unit ? ` (${f.unit})` : ''}</option>
                      {/each}
                    </select>
                  </label>
                {/each}
              {:else if slotsOf(ty.key).length}
                <p class="small muted">{t('health.field.created', { names: slotsOf(ty.key).map((s) => (s.id === 'value' ? label(ty.key) : slotName(s.id, s.name))).join(', ') })}</p>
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
      <button class="btn primary" disabled={!chosen.length} onclick={preview}>{t('health.preview')}</button>
    </div>
  {:else if step === 'preview'}
    <h3>{t('health.previewTitle')}</h3>
    <p class="small muted">{t('health.previewHelp')}</p>
    <ul class="types">
      {#each planned as p (p.key)}
        <li class="card type">
          <div class="row">
            <b class="grow">{label(p.key)}{#if !p.tracker}{' '}<span class="badge">{t('health.new')}</span>{/if}</b>
            <span class="plus">+ {fmtNumber(p.summary.added, 0)}</span>
          </div>
          <div class="small muted">
            {[
              p.summary.unchanged ? t('health.unchanged', { n: p.summary.unchanged }) : '',
              p.summary.updated ? t('health.updated', { n: p.summary.updated }) : '',
              p.summary.skipped ? t('health.skipped', { n: p.summary.skipped }) : '',
              p.ignored ? t('health.ignored', { n: p.ignored }) : '',
            ].filter(Boolean).join(' · ')}
          </div>
          {#each p.sample as e (e.uid)}
            <div class="small sample">{[
              fmtDateTime(e.start) + (e.end ? ` → ${fmtTime(Date.parse(e.end))}` : ''),
              ...Object.entries(e.values).map(([k, v]) => `${slotName(k, k)} ${fmtNumber(v)}`),
              e.note ?? '',
            ].filter(Boolean).join(' · ')}</div>
          {/each}
        </li>
      {/each}
    </ul>
    <div class="row actions">
      <button class="btn" onclick={() => (step = 'choose')}>{t('common.back')}</button>
      <button class="btn primary" onclick={run}>{t('health.import', { n: totals.added + totals.updated })}</button>
    </div>
  {:else}
    <p class="banner">❤️ {t('health.done', { n: totals.added })}</p>
    <p class="small muted">{t('health.doneHelp')}</p>
    <button class="btn" onclick={reset}>{t('common.close')}</button>
  {/if}
</div>

<style>
  .drop { display: grid; gap: 4px; justify-items: center; text-align: center; padding: 24px 12px; border: 2px dashed var(--accent); border-radius: var(--radius-sm); cursor: pointer; }
  .drop input { position: absolute; inline-size: 1px; block-size: 1px; opacity: 0; }
  .drop:focus-within { outline: 3px solid var(--accent); outline-offset: 2px; }
  .types { list-style: none; padding: 0; margin: 0; display: grid; gap: 8px; }
  .type { padding: 12px; }
  .row { display: flex; align-items: center; gap: 10px; }
  .grow { flex: 1; min-width: 0; }
  .detail { display: grid; gap: 8px; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border); }
  .field { display: grid; gap: 2px; }
  .dates { gap: 16px; flex-wrap: wrap; margin-top: 8px; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .all { gap: 8px; margin-bottom: 8px; }
  .actions { justify-content: flex-end; margin-top: 12px; }
  .plus { color: var(--good); font-weight: 700; }
  .sample { color: var(--muted); }
  progress { inline-size: 100%; }
  h3 { font-size: 1rem; margin: 16px 0 8px; }
</style>

<script lang="ts">
  import { createFolds } from '../../lib/folds.svelte';
  import { app, clock, trackerEvents, viewOf } from '../../lib/state.svelte';
  import { db } from '../../lib/db/client';
  import { tagNames } from '../../lib/domain/groups';
  import { tagsOf } from '../../lib/domain/tags';
  import TagInput from '../components/TagInput.svelte';
  import { uuidv7 } from '../../lib/db/ids';
  import { clockDuration, fmtDate, t } from '../../lib/i18n/index.svelte';
  import { back, go, hashParams, replace } from '../../lib/router.svelte';
  import { PALETTE, TEMPLATES } from '../../lib/templates';
  import EmojiPicker from '../components/EmojiPicker.svelte';
  import Fold from '../components/Fold.svelte';
  import DisplayPicker from '../components/DisplayPicker.svelte';
  import TrackerCard from '../components/TrackerCard.svelte';
  import { displayFlags, formatDisplay, parseDisplay, type Display } from '../../lib/domain/display';
  import { displayLabel } from '../../lib/figure';
  import UnitInput from '../components/UnitInput.svelte';
  import CalendarLink from '@connectors/calendar/app/CalendarLink.svelte';
  import TrackerWebhooks from '../components/TrackerWebhooks.svelte';
  import TrackerOutHooks from '../components/TrackerOutHooks.svelte';
  import TrackerForges from '../components/TrackerForges.svelte';
  import { sync } from '../../lib/sync/sync.svelte';
  import TrashEvents from '../components/TrashEvents.svelte';
  import { readSource } from '@connectors/calendar/app/ics';
  import { originsOf } from '../../lib/origin';
  import { accountConnectors, sourceButtons } from '../../lib/connectors/manifest';
  import ConnectorLinks from '../components/ConnectorLinks.svelte';
  import { lookOf } from '../../lib/sources.svelte';
  import { toast } from '../../lib/state.svelte';
  import type { DisplayMode, GoalKind, Period, Polarity, TileSize, Tracker, TrackerField } from '../../lib/types';
  import { TILE_SIZES, tileSize } from '../../lib/domain/tile';
  import { achievementsEnabled } from '../../lib/domain/achievements';

  let { id = null, template = null }: { id?: string | null; template?: string | null } = $props();

  // svelte-ignore state_referenced_locally
  const existing = id ? (app.trackers.find((x) => x.id === id) ?? app.archived.find((x) => x.id === id) ?? null) : null;
  // svelte-ignore state_referenced_locally
  const tpl = template ? TEMPLATES.find((x) => x.id === template) : undefined;

  let name = $state(existing?.name ?? (tpl ? t(tpl.name) : ''));
  let icon = $state(existing?.icon ?? tpl?.icon ?? '');
  let color = $state(existing?.color ?? tpl?.color ?? PALETTE[5]);
  let polarity = $state<Polarity>(existing?.polarity ?? tpl?.polarity ?? 'good');
  let mode = $state<DisplayMode>(existing?.display_mode ?? tpl?.display_mode ?? 'frequency');
  /** Countdown to the next planned event instead of the past (concerts, appointments). */
  /** What the tile shows big: null for Auto. The countdown was a choice of its own before. */
  let display = $state<Display | null>(
    parseDisplay(existing?.display) ?? (existing?.show_next || tpl?.show_next ? { kind: 'next' } : null),
  );
  /** Periods with a start and an end (sleep, fasting), rather than instant events. */
  let span = $state<boolean>(!!(existing?.span ?? tpl?.span));
  /** The goal of a span tracker is a length, entered in hours and stored in minutes. */
  // svelte-ignore state_referenced_locally
  let goalHours = $state<number>(span ? (existing?.goal_count ?? tpl?.goal?.count ?? 420) / 60 : 7);
  let goalKind = $state<GoalKind | ''>(existing?.goal_kind ?? tpl?.goal?.kind ?? '');
  let goalCount = $state<number>(existing?.goal_count ?? tpl?.goal?.count ?? 1);
  let goalPeriod = $state<Period>(existing?.goal_period ?? tpl?.goal?.period ?? 'week');
  // svelte-ignore state_referenced_locally
  let fields = $state(
    existing
      ? app.fields
          .filter((f) => f.tracker_id === existing.id)
          .map((f) => ({ id: f.id, name: f.name, unit: f.unit ?? '' }))
      : // New measures get their id now, so that the tile can already show one of them.
        (tpl?.fields ?? []).map((f) => ({ id: uuidv7(), name: t(f.name), unit: f.unit })),
  );
  /** Trophies: null = by type (disabled for a neutral tracker). */
  let trophies = $state<number | null>(existing?.achievements ?? tpl?.achievements ?? null);
  const trophiesOn = $derived(achievementsEnabled({ achievements: trophies, polarity }));
  /** Tile size: null = automatic. */
  let tile = $state<TileSize | null>(existing?.tile ?? null);

  // svelte-ignore state_referenced_locally
  let hideLog = $state(existing?.hide_log === 1);
  // ---------- the tracker as it would be saved, for the preview and the display choice ----------
  const goalTotal = $derived(goalKind ? (span ? Math.round(goalHours * 60) : goalCount) : null);
  // svelte-ignore state_referenced_locally
  const draft: Tracker = $derived({
    ...(existing ?? {
      id: 'new',
      sort_order: 0,
      archived_at: null,
      created_at: new Date(clock.now).toISOString(),
      updated_at: '',
      deleted_at: null,
      device_id: '',
    }),
    name: name.trim() || t('form.name'),
    icon: icon.trim() || null,
    color,
    polarity,
    ...displayFlags(formatDisplay(display), mode),
    goal_kind: goalKind || null,
    goal_count: goalTotal,
    goal_period: goalKind ? goalPeriod : null,
    span: span ? 1 : null,
    achievements: trophies,
    tile,
    display: formatDisplay(display),
    hide_log: hideLog ? 1 : null,
  });
  const draftFields: TrackerField[] = $derived(
    fields
      .filter((f) => f.name.trim())
      .map((f, i) => ({
        id: f.id,
        tracker_id: draft.id,
        name: f.name.trim(),
        unit: f.unit || null,
        sort_order: i,
        created_at: '',
        updated_at: '',
        deleted_at: null,
        device_id: '',
      })),
  );
  const entries = trackerEvents(() => existing?.id);
  const preview = $derived(viewOf(draft, clock.now, draftFields, undefined, entries.events));
  /** The choice, while it still makes sense (a removed goal or measure falls back to Auto). */
  const chosen = $derived(display && formatDisplay(preview.display) === formatDisplay(display) ? display : null);
  const autoTile = $derived(tileSize({ ...draft, tile: null }, preview.display));

  // ---------- folds: one open at a time, each closed one sums up its settings ----------
  /** `?fold=goal`: the setting a greyed-out display choice of the tile needs (see DisplayPicker); `?fold=webhook` from the outgoing webhooks overview, `?fold=forges` from the forge accounts one. */
  const asked = hashParams().get('fold');
  const askedFold = asked === 'forges' || asked === 'calendar' ? 'sources' : asked;
  const folds = createFolds(
    existing
      ? askedFold && ['type', 'fields', 'goal', 'webhook', 'sources'].includes(askedFold)
        ? askedFold
        : null
      : 'name',
  );
  const fold = folds.fold;
  const sumName = $derived(
    name.trim() ? `${icon.trim() ? icon.trim() + ' ' : ''}${name.trim()}` : t('form.sum.unnamed'),
  );
  const sumType = $derived(
    `${t(`form.polarity.${polarity}`)} · ${t(span ? 'form.kind.span' : 'form.kind.instant').toLocaleLowerCase()}`,
  );
  const sumFields = $derived(draftFields.length ? draftFields.map((f) => f.name).join(', ') : t('form.sum.noFields'));
  const sumGoal = $derived(
    goalKind
      ? t(goalKind === 'max' ? 'form.sum.goalMax' : 'form.sum.goalMin', {
          n: span ? clockDuration(goalHours * 3_600_000) : t('form.sum.times', { n: goalCount }),
          period: t(`period.${goalPeriod}`),
        })
      : t('form.sum.noGoal'),
  );
  const sumDisplay = $derived(
    t('form.sum.display', {
      what: chosen
        ? displayLabel(chosen, preview)
        : t('form.sum.auto', { what: displayLabel(preview.display, preview).toLocaleLowerCase() }),
      size: t(`form.tile.${tile ?? 'auto'}`).toLocaleLowerCase(),
    }),
  );

  /** Calendars feeding this tracker: linked on the server, or seen on imported events. */
  let linkedFeeds = $state<string[]>([]);
  let calLink = $state<ReturnType<typeof CalendarLink>>();
  /** This tracker's own trash: its events deleted one by one. */
  const trashed = $derived(existing ? app.deletedEvents.filter((e) => e.tracker_id === existing.id) : []);
  async function emptyOwnTrash() {
    if (!existing || !confirm(t('form.trash.emptyConfirm', { n: trashed.length, name: existing.name }))) return;
    await db.write('emptyTrash', existing.id);
    toast(t('settings.trash.emptied'), { icon: '🔥' });
  }
  const sumCalendar = $derived.by(() => {
    const names = new Set(linkedFeeds);
    if (existing)
      for (const e of entries.events) {
        const src = readSource(e.source);
        if (src) names.add(src.cal);
      }
    return names.size ? [...names].join(', ') : t('calendar.sum.none');
  });

  let forgeNames = $state<string[]>([]);
  /** What the imports and readers brought to this tracker: entries and last arrival, per kind of source. */
  const brought = $derived.by(() => {
    const by: Record<string, { n: number; last: string }> = {};
    if (existing)
      for (const e of entries.events) {
        for (const { key: origin } of originsOf(e, () => '')) {
          // Forge accounts and calendars are sources like the others: one button each.
          const key = origin.startsWith('forge:') ? 'forges' : origin.startsWith('cal:') ? 'calendar' : origin;
          if (key !== 'forges' && key !== 'calendar' && !BROUGHT.some((b) => b.key === key)) continue;
          const b = (by[key] ??= { n: 0, last: '' });
          b.n++;
          if ((e.created_at ?? '') > b.last) b.last = e.created_at ?? '';
        }
      }
    return by;
  });
  /** The connectors whose accounts and links are described by their manifest alone. */
  const GENERIC = accountConnectors().map((m) => m.id);
  const healthCount = $derived(brought.health?.n ?? 0);
  /** The sources that bring entries from outside and have a button here (declared in their manifest). */
  const BROUGHT = sourceButtons().map((m) => ({ key: m.id, icon: m.icon, label: m.origin as 'health.origin' }));
  /** External data: the calendars and forge accounts that feed the tracker. */
  const sumSources = $derived.by(() => {
    const cal = sumCalendar === t('calendar.sum.none') ? '' : t('sources.sum.calendar', { names: sumCalendar });
    const forges = forgeNames.length ? t('sources.sum.commits', { names: forgeNames.join(', ') }) : '';
    const others = BROUGHT.filter((b) => brought[b.key]).map((b) => t(b.label));
    return [cal, forges, ...others].filter(Boolean).join(' · ') || t('sources.sum.none');
  });
  /** Which source's settings are open under the row of source buttons. */
  // svelte-ignore state_referenced_locally
  let panel = $state<'calendar' | 'forges' | 'health' | 'strava' | 'lichess' | null>(
    asked === 'forges' ? 'forges' : asked === 'calendar' ? 'calendar' : null,
  );
  const togglePanel = (p: NonNullable<typeof panel>) => (panel = panel === p ? null : p);
  const calLinked = $derived(sumCalendar !== t('calendar.sum.none'));
  /** Every source button, in the order they show: what the tracker reads (calendars, forges) and what it was brought. */
  const SOURCES = $derived([
    { key: 'calendar', icon: '📆', label: t('sources.calendar'), on: calLinked || !!brought.calendar },
    { key: 'forges', icon: '🧑‍💻', label: t('sources.commits'), on: forgeNames.length > 0 || !!brought.forges },
    ...BROUGHT.map((b) => ({
      key: b.key,
      icon: lookOf(b.key)?.icon || b.icon,
      label: lookOf(b.key)?.label || t(b.label),
      on: !!brought[b.key],
    })),
  ]);
  const fed = $derived(
    Object.keys(brought).length > 0 || forgeNames.length > 0 || sumCalendar !== t('calendar.sum.none'),
  );
  /** Entries also typed by hand (the +1 button). */
  // svelte-ignore state_referenced_locally
  let tags = $state<string[]>(existing ? tagsOf(existing) : []);
  let pinned = $state(existing?.pinned === 1);
  let manual = $state(existing?.manual !== 0);
  /** Something was just linked: the +1 button goes, as the data now comes from outside. */
  function linked() {
    if (!manual || !existing) return;
    manual = false;
    void db.write('setManual', existing.id, false);
    toast(t('sources.manualOff'), { icon: '✋' });
  }
  let hookNames = $state<string[]>([]);
  let outNames = $state<string[]>([]);
  const sumHooks = $derived(
    hookNames.length || outNames.length
      ? [
          hookNames.length ? t('hook.sum.in', { names: hookNames.join(', ') }) : '',
          outNames.length ? t('hook.sum.out', { names: outNames.join(', ') }) : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : t('hook.sum.none'),
  );

  /** 6 × 2 pattern of each size: filled cells. */
  const MINI: Record<TileSize | 'auto', number[]> = {
    auto: [],
    small: [0, 1],
    normal: [0, 1, 2],
    wide: [0, 1, 2, 3, 4, 5],
    tall: [0, 1, 2, 6, 7, 8],
  };
  let busy = $state(false);

  function setPolarity(p: Polarity) {
    polarity = p;
    if (!existing) mode = p === 'bad' ? 'abstinence' : 'frequency';
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    try {
      const tr = await db.write(
        'saveTracker',
        {
          id: existing?.id,
          name,
          icon: icon.trim() || null,
          color,
          polarity,
          display_mode: draft.display_mode,
          goal_kind: draft.goal_kind,
          goal_count: draft.goal_count,
          span: draft.span,
          achievements: trophies,
          tile,
          show_next: draft.show_next,
          display: formatDisplay(chosen),
          manual: manual ? null : 0,
          tagList: $state.snapshot(tags),
          pinned: pinned ? 1 : null,
          hide_log: hideLog ? 1 : null,
          goal_period: draft.goal_period,
        },
        $state.snapshot(fields).map((f) => ({ id: f.id, name: f.name, unit: f.unit || null })),
      );
      // A calendar checked in its fold but not linked yet is linked now, not dropped.
      if (calLink && !(await calLink.finish())) {
        folds.open = 'calendar';
        return;
      }
      if (existing) back();
      else replace(`t/${tr.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    } finally {
      busy = false;
    }
  }

  async function archive() {
    if (!existing) return;
    await db.write('setArchived', existing.id, !existing.archived_at);
    go('');
  }

  async function remove() {
    if (!existing || !confirm(t('form.deleteConfirm', { name: existing.name }))) return;
    const { id, name } = existing;
    await db.write('deleteTracker', id);
    toast(
      t('form.deleted', { name }),
      { icon: '🗑️', action: { label: t('common.undo'), run: () => void db.write('restoreTracker', id) } },
      8000,
    );
    replace('');
  }
</script>

<div class="page">
  <header class="topbar">
    <button class="icon-btn" onclick={back} aria-label={t('common.back')}>←</button>
    <h1>{existing ? t('form.editTitle') : t('form.newTitle')}</h1>
  </header>

  {#if !existing}
    <section class="templates" aria-labelledby="tpl-title">
      <h2 id="tpl-title">{t('form.templates')}</h2>
      <p class="small muted">{t('form.templatesHelp')}</p>
      <div class="row">
        <a
          class="btn small"
          href="#/new"
          aria-current={!template}
          onclick={(e) => {
            e.preventDefault();
            replace('new');
          }}
        >
          ✏️ {t('form.templateBlank')}
        </a>
        {#each TEMPLATES as tp (tp.id)}
          <a
            class="btn small"
            href="#/new/{tp.id}"
            aria-current={template === tp.id}
            onclick={(e) => {
              e.preventDefault();
              replace(`new/${tp.id}`);
            }}
          >
            {tp.icon}
            {t(tp.name)}
          </a>
        {/each}
      </div>
    </section>
  {/if}

  {#key template}
    <form onsubmit={save}>
      <div class="preview {autoTile}" class:fixed={tile} inert aria-hidden="true">
        <span class="label">{t('form.preview')}</span>
        <div class="tile {tile ?? autoTile}"><TrackerCard view={preview} now={clock.now} onlog={() => {}} /></div>
      </div>

      <div class="folds">
        <Fold id="t-name" icon="✏️" color="#0090ff" title={t('form.fold.name')} summary={sumName} {...fold('name')}>
          <label class="field">
            <span>{t('form.name')}</span>
            <input type="text" bind:value={name} required maxlength="80" placeholder={t('form.namePlaceholder')} />
          </label>
          <div class="field">
            <span>{t('form.tags')}</span>
            <TagInput bind:value={tags} suggestions={tagNames(app.trackers)} />
            <span class="small muted">{t('form.tagsHelp')}</span>
          </div>
          <label class="toggle pin">
            <span>📌 {t('form.pin')}<br /><span class="small muted">{t('form.pinHelp')}</span></span>
            <input type="checkbox" bind:checked={pinned} />
          </label>
          <div class="field">
            <span>{t('form.icon')}</span>
            <EmojiPicker bind:value={icon} />
          </div>
          <div class="field">
            <span>{t('form.color')}</span>
            <div class="row">
              {#each PALETTE as c (c)}
                <button
                  type="button"
                  class="swatch"
                  style:background={c}
                  aria-pressed={color === c}
                  aria-label={c}
                  onclick={() => (color = c)}
                ></button>
              {/each}
            </div>
          </div>
        </Fold>

        <Fold id="t-type" icon="🧭" color="#6e56cf" title={t('form.fold.type')} summary={sumType} {...fold('type')}>
          <div class="field">
            <span>{t('form.polarity')}</span>
            <div class="segmented">
              {#each ['good', 'bad', 'neutral'] as const as p (p)}
                <button type="button" aria-pressed={polarity === p} onclick={() => setPolarity(p)}>
                  {t(`form.polarity.${p}`)}
                </button>
              {/each}
            </div>
          </div>
          <div class="field">
            <span>{t('form.kind')}</span>
            <div class="segmented">
              <button type="button" aria-pressed={!span} onclick={() => (span = false)}>
                ⚡ {t('form.kind.instant')}
              </button>
              <button type="button" aria-pressed={span} onclick={() => (span = true)}>⏱️ {t('form.kind.span')}</button>
            </div>
            <span class="small muted">{t(span ? 'form.kind.spanHelp' : 'form.kind.instantHelp')}</span>
          </div>
        </Fold>

        <Fold
          id="t-fields"
          icon="📏"
          color="#12a594"
          title={t('form.fold.fields')}
          summary={sumFields}
          {...fold('fields')}
        >
          <div class="field">
            <span class="small muted" style="font-weight:400">{t('form.fieldsHelp')}</span>
            {#each fields as f, i (f.id)}
              <div class="field-row">
                <input
                  type="text"
                  bind:value={f.name}
                  placeholder={t('form.fieldName')}
                  aria-label={t('form.fieldName')}
                />
                <UnitInput bind:value={f.unit} />
                <button
                  type="button"
                  class="icon-btn"
                  aria-label={t('common.delete')}
                  onclick={() => fields.splice(i, 1)}
                >
                  ✕
                </button>
              </div>
            {/each}
            <div>
              <button type="button" class="btn small" onclick={() => fields.push({ id: uuidv7(), name: '', unit: '' })}>
                ＋ {t('form.addField')}
              </button>
            </div>
          </div>
        </Fold>

        <Fold id="t-goal" icon="🎯" color="#46a758" title={t('form.fold.goal')} summary={sumGoal} {...fold('goal')}>
          <div class="field">
            <div class="segmented">
              <button type="button" aria-pressed={goalKind === ''} onclick={() => (goalKind = '')}>
                {t('form.goal.none')}
              </button>
              <button type="button" aria-pressed={goalKind === 'max'} onclick={() => (goalKind = 'max')}>
                {t('form.goal.max')}
              </button>
              <button type="button" aria-pressed={goalKind === 'min'} onclick={() => (goalKind = 'min')}>
                {t('form.goal.min')}
              </button>
            </div>
            {#if goalKind}
              <div class="row">
                {#if span}
                  <input
                    type="number"
                    min="0"
                    max="1000"
                    step="0.25"
                    bind:value={goalHours}
                    style="width:96px"
                    aria-label={t('form.goal')}
                  />
                  <span>{t('form.goal.hoursPer')}</span>
                {:else}
                  <input
                    type="number"
                    min="0"
                    max="10000"
                    bind:value={goalCount}
                    style="width:96px"
                    aria-label={t('form.goal')}
                  />
                  <span>{t('form.goal.times')}</span>
                {/if}
                <select bind:value={goalPeriod} style="width:auto">
                  <option value="day">{t('period.day')}</option>
                  <option value="week">{t('period.week')}</option>
                  <option value="month">{t('period.month')}</option>
                </select>
              </div>
            {/if}
          </div>
        </Fold>

        <Fold
          id="t-display"
          icon="👁️"
          color="#f76b15"
          title={t('form.fold.display')}
          summary={sumDisplay}
          {...fold('display')}
        >
          <div class="field">
            <span>{t('display.big')}</span>
            <DisplayPicker
              view={preview}
              value={chosen}
              now={clock.now}
              onpick={(d) => (display = d)}
              onunlock={(u) => (folds.open = u === 'span' ? 'type' : u)}
            />
            <span class="small muted">{t('display.help')}</span>
          </div>
          <div class="field">
            <span>{t('display.size')}</span>
            <div class="sizes">
              {#each [null, ...TILE_SIZES] as sz (sz ?? 'auto')}
                <button type="button" class="size" aria-pressed={tile === sz} onclick={() => (tile = sz)}>
                  <span class="mini" aria-hidden="true">
                    {#each { length: 12 } as _, i (i)}<b class:x={MINI[sz ?? autoTile].includes(i)}></b>{/each}
                  </span>
                  {t(`form.tile.${sz ?? 'auto'}`)}
                </button>
              {/each}
            </div>
            <span class="small muted">
              {tile ? t('form.tile.help') : t('form.tile.autoHelp', { size: t(`form.tile.${autoTile}`).toLowerCase() })}
            </span>
          </div>
          <label class="toggle pin">
            <span>{t('form.hideLog')}<br /><span class="small muted">{t('form.hideLogHelp')}</span></span>
            <input type="checkbox" bind:checked={hideLog} />
          </label>
        </Fold>

        <Fold
          id="t-sources"
          icon="📥"
          color="#0090ff"
          title={t('sources.fold')}
          summary={sumSources}
          {...fold('sources')}
        >
          {#if existing}
            <p class="small muted intro">{t('sources.intro')}</p>
            <div class="srcs" role="group" aria-label={t('sources.kind')}>
              <button
                type="button"
                class="src"
                class:on={manual}
                aria-pressed={manual}
                onclick={() => (manual = !manual)}
              >
                ✍️ {t('sources.hand')}
              </button>
              {#each SOURCES as b (b.key)}
                <button
                  type="button"
                  class="src"
                  class:on={b.on}
                  class:open={panel === b.key}
                  aria-expanded={panel === b.key}
                  onclick={() => togglePanel(b.key as NonNullable<typeof panel>)}
                >
                  {b.icon}
                  {b.label}
                </button>
              {/each}
            </div>
            {#each SOURCES as b (b.key)}
              <div class="source" hidden={panel !== b.key}>
                <div class="row head">
                  <span class="small muted grow">
                    {brought[b.key]
                      ? t('sources.brought.count', {
                          n: brought[b.key].n,
                          date: fmtDate(Date.parse(brought[b.key].last)),
                        })
                      : t('sources.brought.none')}
                  </span>
                  <button type="button" class="btn small" onclick={() => go('settings?fold=accounts')}>
                    ⚙️ {t('source.settings')}
                  </button>
                </div>
                {#if b.key === 'calendar'}
                  <CalendarLink
                    bind:this={calLink}
                    tracker={existing}
                    onfeeds={(names) => (linkedFeeds = names)}
                    onlinked={linked}
                  />
                {:else if b.key === 'forges'}
                  <TrackerForges tracker={existing} onnames={(names) => (forgeNames = names)} onlinked={linked} />
                {:else if GENERIC.includes(b.key)}
                  <ConnectorLinks connector={b.key} tracker={existing} onlinked={linked} />
                {:else if !brought[b.key]}
                  <p class="small muted">{t(`sources.${b.key}.none` as 'sources.health.none')}</p>
                {/if}
              </div>
            {/each}
          {:else}
            <p class="small muted">{t('sources.saveFirst')}</p>
          {/if}
        </Fold>

        <Fold id="t-webhook" icon="🔗" color="#8e4ec6" title={t('hook.fold')} summary={sumHooks} {...fold('webhook')}>
          {#if existing}
            <h4 class="sub">📥 {t('hook.in')}</h4>
            <TrackerWebhooks tracker={existing} {span} onnames={(names) => (hookNames = names)} />
            {#if sync.mode === 'server' && sync.user}
              <h4 class="sub">📤 {t('hook.out')}</h4>
              <TrackerOutHooks tracker={existing} {span} onnames={(names) => (outNames = names)} />
            {/if}
          {:else}
            <p class="small muted">{t('hook.saveFirst')}</p>
          {/if}
        </Fold>

        <Fold
          id="t-trophies"
          icon="🏆"
          color="#ffb224"
          title={t('form.fold.trophies')}
          summary={t(trophiesOn ? 'form.sum.trophiesOn' : 'form.sum.trophiesOff')}
          {...fold('trophies')}
        >
          <div class="field">
            <div class="segmented">
              <button
                type="button"
                aria-pressed={trophiesOn}
                onclick={() => (trophies = polarity === 'neutral' ? 1 : null)}
              >
                {t('form.trophies.on')}
              </button>
              <button
                type="button"
                aria-pressed={!trophiesOn}
                onclick={() => (trophies = polarity === 'neutral' ? null : 0)}
              >
                {t('form.trophies.off')}
              </button>
            </div>
            <span class="small muted">
              {t(
                polarity === 'bad'
                  ? 'form.trophies.helpBad'
                  : polarity === 'good'
                    ? 'form.trophies.helpGood'
                    : 'form.trophies.helpNeutral',
              )}
            </span>
          </div>
        </Fold>

        {#if trashed.length}
          <Fold
            id="t-trash"
            icon="🗑️"
            color="#e5484d"
            title={t('settings.trash')}
            summary={t('settings.sum.trash', { n: trashed.length })}
            {...fold('trash')}
          >
            <p class="small muted">{t('form.trash.help')}</p>
            <div class="card trash">
              <TrashEvents events={trashed} withTracker={false} />
              <div class="trash-empty">
                <button type="button" class="btn small danger" onclick={emptyOwnTrash}>
                  🔥 {t('settings.trash.empty')}
                </button>
              </div>
            </div>
          </Fold>
        {/if}
      </div>

      {#if !existing}<p class="small muted optional">{t('form.optional')}</p>{/if}

      <div class="row" style="margin-top:20px">
        <button type="submit" class="btn primary" disabled={busy}>{t('common.save')}</button>
        <button type="button" class="btn" onclick={back}>{t('common.cancel')}</button>
      </div>
    </form>
  {/key}

  {#if existing}
    <div class="section actions">
      <div class="action">
        <button class="btn" onclick={archive}>
          📦 {existing.archived_at ? t('form.unarchive') : t('form.archive')}
        </button>
        <p class="small muted">{existing.archived_at ? t('form.unarchiveHelp') : t('form.archiveHelp')}</p>
      </div>
      <div class="action">
        <button class="btn danger" onclick={remove}>🗑️ {t('form.deleteTracker')}</button>
        <p class="small muted">{t('form.deleteHelp')}</p>
      </div>
    </div>
  {/if}
</div>

<style>
  .sub {
    margin: 4px 0 6px;
    font-size: 0.95rem;
  }
  .sub ~ .sub {
    margin-top: 24px;
  }
  .sub + :global(p) {
    margin-top: 0;
  }
  .folds {
    display: grid;
    gap: 12px;
  }
  .intro {
    margin: 0 0 10px;
  }
  .manual {
    display: flex;
    align-items: center;
    gap: 12px;
    justify-content: space-between;
    border-top: 1px solid var(--border);
    padding-top: 12px;
    margin-top: 16px;
  }
  .pin {
    display: flex;
    align-items: center;
    gap: 12px;
    justify-content: space-between;
  }
  .pin input {
    width: 22px;
    height: 22px;
    accent-color: var(--accent);
    flex: none;
  }
  .source {
    margin-top: 14px;
  }
  .srcs {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 12px 0 6px;
  }
  .src {
    border: 1.5px dashed color-mix(in srgb, var(--muted) 70%, transparent);
    background: transparent;
    color: var(--muted);
    border-radius: 999px;
    padding: 8px 14px;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  .src.on {
    border-style: solid;
    border-color: var(--accent);
    background: var(--accent);
    color: var(--accent-text);
  }
  .src.open {
    outline: 2px solid var(--text);
    outline-offset: 2px;
  }
  .source[hidden] {
    display: none;
  }
  .folds .field:first-child {
    margin-top: 0;
  }
  .preview {
    display: grid;
    gap: 6px;
    margin-bottom: 16px;
  }
  .preview .label {
    font-size: 0.75rem;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  .preview .tile {
    width: calc(50% - 6px);
    min-width: 0;
  }
  .preview .tile.wide {
    width: 100%;
  }
  .preview .tile.small {
    width: calc(25% - 9px);
    min-width: 96px;
  }
  .preview .tile.tall {
    min-height: 260px;
    display: grid;
  }
  .optional {
    text-align: center;
    margin: 14px 0 0;
  }
  .actions {
    display: grid;
    gap: 12px;
  }
  .sizes {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 6px;
  }
  .size {
    display: grid;
    justify-items: center;
    gap: 6px;
    padding: 10px 2px 8px;
    cursor: pointer;
    border: 2px solid var(--border);
    border-radius: 14px;
    background: var(--surface);
    color: inherit;
    font: inherit;
    font-size: 0.8rem;
    font-weight: 600;
  }
  .size[aria-pressed='true'] {
    border-color: var(--accent);
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 8%, var(--surface));
  }
  .mini {
    display: grid;
    grid-template-columns: repeat(6, 6px);
    grid-template-rows: repeat(2, 8px);
    gap: 2px;
  }
  .mini b {
    border-radius: 2px;
    background: var(--border);
  }
  .mini b.x {
    background: var(--muted);
  }
  .size[aria-pressed='true'] .mini b.x {
    background: var(--accent);
  }
  .action p {
    margin: 4px 0 0;
  }
  .trash {
    padding: 4px 16px 4px;
  }
  .trash-empty {
    display: flex;
    justify-content: flex-end;
    border-top: 1px solid var(--border);
    padding: 12px 0 8px;
  }
  .field-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    gap: 8px;
    align-items: start;
  }
  .templates {
    background: var(--surface-2);
    border: 1px dashed var(--border);
    border-radius: 16px;
    padding: 12px 14px;
    margin-bottom: 20px;
  }
  .templates h2 {
    margin: 0;
    font-size: 0.85rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  .templates p {
    margin: 4px 0 10px;
  }
  a.btn[aria-current='true'] {
    border-color: var(--accent);
    outline: 2px solid var(--accent);
  }
  .swatch {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    border: 3px solid var(--bg);
    outline: 1px solid var(--border);
    cursor: pointer;
  }
  .swatch[aria-pressed='true'] {
    outline: 3px solid var(--text);
  }
  a.btn {
    text-decoration: none;
    color: inherit;
  }
  a.btn[aria-current='true'] {
    border-color: var(--accent);
  }
</style>

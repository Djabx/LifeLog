<script lang="ts">
  import { app, clock } from '../../lib/state.svelte';
  import { db } from '../../lib/db/client';
  import { back, replace, go } from '../../lib/router.svelte';
  import { clockDuration, fmtKey, fmtNumber, t } from '../../lib/i18n/index.svelte';
  import { valueText } from '../../lib/reading';
  import { nextPeriod, previousPeriod } from '../../lib/domain/time';
  import { EVERYTHING, inView, resolveView, showsUntagged, tagNames } from '../../lib/domain/groups';
  import { homeChips } from '../../lib/home-chips';
  import type { Highlight, Overview, OverviewPeriod, OverviewRow } from '../../lib/domain/overview';
  import { sideScroll } from '../../lib/side-scroll';

  /** The month or year overview across tiles (ADR 0085). */
  let { period, periodKey, tag }: { period: OverviewPeriod; periodKey: string | null; tag: string | null } = $props();

  let data = $state.raw<Overview | null>(null);
  let ticket = 0;
  /** Read again after every change, and when the day changes (not at each tick of the clock). */
  const today = $derived(new Date(clock.now).toDateString());
  $effect(() => {
    void app.rev;
    void today;
    const mine = ++ticket;
    void db.call('overview', period, periodKey, Date.now()).then((o) => {
      if (mine === ticket) data = o;
    });
  });

  const byId = $derived(new Map(app.tiles.map((tr) => [tr.id, tr])));
  /** In the order of the home screen; a tile gone since the figures were read is left out. */
  const present = $derived((data?.rows ?? []).filter((r) => byId.has(r.tileId)));
  /** The home screen's chips. None chosen in the address, or one that is gone: All. */
  const chips = $derived(homeChips(app.tiles, app.tagRows));
  const view = $derived(
    resolveView(
      tag ?? EVERYTHING,
      tagNames(app.tiles, app.tagRows),
      app.tiles.some((tr) => tr.pinned === 1),
      showsUntagged(app.tiles),
    ),
  );
  const shown = $derived.by(() => {
    const ids = new Set(inView(app.tiles, view).map((tr) => tr.id));
    return present.filter((r) => ids.has(r.tileId));
  });
  /** A few at most: one of each tile first, then the biggest months. */
  const highlights = $derived.by(() => {
    const ids = new Set(shown.map((r) => r.tileId));
    const mine = (data?.highlights ?? []).filter((h) => ids.has(h.tileId));
    return [...mine.filter((h) => h.kind !== 'month'), ...mine.filter((h) => h.kind === 'month')].slice(0, 6);
  });

  const range = $derived(data?.range);
  const shortDay = (day: string) => fmtKey(day, { day: 'numeric', month: 'numeric' });
  /** The compared days carry their year in the year view, or both ranges would read the same. */
  const comparedDay = (day: string) =>
    range!.period === 'year' ? fmtKey(day, { day: 'numeric', month: 'numeric', year: 'numeric' }) : shortDay(day);
  const comparable = $derived(present.some((r) => r.countDelta !== null));
  const monthName = (key: string) => fmtKey(key, { month: 'long' });
  const title = $derived(
    !range ? '' : range.period === 'year' ? range.key : fmtKey(range.key, { month: 'long', year: 'numeric' }),
  );
  const prevName = $derived(
    !range
      ? ''
      : range.period === 'year'
        ? previousPeriod(range.key, 'year')
        : monthName(previousPeriod(range.key, 'month')),
  );

  /** Period and tag are both in the address, so coming back from a tile finds them (ADR 0092). */
  const show = (p: OverviewPeriod, key: string | null, only = tag) =>
    replace(`overview/${p}${key ? '/' + key : ''}${only === null ? '' : '?' + new URLSearchParams({ tag: only })}`);

  const signed = (n: number, text: (v: number) => string) => (n > 0 ? '+' : n < 0 ? '−' : '±') + text(Math.abs(n));
  const fieldOf = (id: string) => app.fields.find((f) => f.id === id);

  /** The big figure of a card, and the word under it. */
  function figure(r: OverviewRow): [string, string] {
    return r.avgMs !== null
      ? [clockDuration(r.avgMs), t('overview.average')]
      : [fmtNumber(r.count), t(r.count === 1 ? 'overview.time' : 'overview.times')];
  }
  function detail(r: OverviewRow): string {
    const parts = r.measures.slice(0, 2).map((m) => {
      const f = fieldOf(m.fieldId);
      if (!f) return '';
      const value = valueText(f, m.agg === 'avg' ? Math.round(m.value * 10) / 10 : m.value);
      return m.agg === 'avg' ? t('overview.avgOf', { name: f.name, value }) : value;
    });
    if (r.avgMs !== null) parts.unshift(t(r.count === 1 ? 'overview.night' : 'overview.nights', { n: r.count }));
    if (r.pause) parts.push(t('overview.pauseShort', { n: r.pause.days }));
    return parts.filter(Boolean).join(' · ');
  }
  function versus(r: OverviewRow): string {
    const parts: string[] = [];
    if (r.avgMs !== null) {
      if (r.avgDelta !== null) parts.push(signed(r.avgDelta, clockDuration));
    } else if (r.countDelta !== null) {
      parts.push(signed(r.countDelta, fmtNumber));
      const m = r.measures.find((x) => x.agg === 'sum' && x.delta !== null);
      const f = m && fieldOf(m.fieldId);
      if (m && f) parts.push(signed(m.delta!, (v) => valueText(f, v)));
    }
    return parts.length ? t('overview.versus', { delta: parts.join(' · '), period: prevName }) : '';
  }

  function barLabel(i: number): string {
    if (range!.period === 'month') return String(i * 7 + 1);
    return fmtKey(`${range!.key}-${String(i + 1).padStart(2, '0')}`, { month: 'narrow' });
  }
  const tallest = (r: OverviewRow) => Math.max(...r.bars, 0);

  function highlight(h: Highlight): { icon: string; title: string; text: string } {
    const tr = byId.get(h.tileId)!;
    const tile = tr.name;
    const icon = tr.icon ?? '🏆';
    if (h.kind === 'pause')
      return {
        icon,
        title: t('overview.pause', { tile }),
        text: t('overview.pauseText', { n: h.days, from: shortDay(h.from), to: shortDay(h.to) }),
      };
    if (h.kind === 'month')
      return {
        icon,
        title: t('overview.best', { tile }),
        text: t('overview.bestText', { month: monthName(h.month), n: h.count }),
      };
    const date = shortDay(h.day);
    if (h.kind === 'longest')
      return {
        icon,
        title: t('overview.longest', { tile }),
        text: t('overview.on', { value: clockDuration(h.ms), date }),
      };
    const f = fieldOf(h.fieldId);
    return {
      icon,
      title: t(`overview.record.${range!.period}`, { tile, measure: f?.name.toLowerCase() ?? '' }),
      text: t('overview.on', { value: f ? valueText(f, h.value) : fmtNumber(h.value), date }),
    };
  }
</script>

<div class="page">
  <header class="topbar">
    <button class="icon-btn" onclick={back} aria-label={t('common.back')}>←</button>
    <h1>{t('overview.title')}</h1>
  </header>

  <div class="seg" role="group" aria-label={t('overview.period')}>
    <button aria-pressed={period === 'month'} onclick={() => show('month', null)}>{t('overview.month')}</button>
    <button aria-pressed={period === 'year'} onclick={() => show('year', null)}>{t('overview.year')}</button>
  </div>

  {#if data && range}
    <div class="nav">
      <button
        class="icon-btn"
        disabled={!data.hasOlder}
        onclick={() => show(period, previousPeriod(range.key, period))}
        aria-label={t('overview.prev')}
      >
        ‹
      </button>
      <h2>{title}</h2>
      <button
        class="icon-btn"
        disabled={range.current}
        onclick={() => show(period, nextPeriod(range.key, period))}
        aria-label={t('overview.next')}
      >
        ›
      </button>
    </div>
    <p class="small muted span">
      {t('overview.range', { from: shortDay(range.from), to: shortDay(range.to) })}{#if comparable}, {t(
          'overview.compared',
          { from: comparedDay(range.prevFrom), to: comparedDay(range.prevTo) },
        )}{/if}
    </p>

    {#if chips.length > 1}
      <nav class="chips" {@attach sideScroll} aria-label={t('form.tags')}>
        {#each chips as c (c.key)}
          {const on = $derived(c.view.kind === view.kind && (view.kind !== 'tag' || view.name === c.key))}
          <button
            class={['chip', { on }]}
            aria-pressed={on}
            onclick={() => show(period, periodKey, c.view.kind === 'all' ? null : c.key)}
          >
            {#if c.icon}<span aria-hidden="true">{c.icon}</span>
            {/if}{c.label} <small>{c.count}</small>
          </button>
        {/each}
      </nav>
    {/if}

    {#each shown as r (r.tileId)}
      {const tr = $derived(byId.get(r.tileId)!)}
      {const fig = $derived(figure(r))}
      <button class="card tile" style:--c={tr.color ?? 'var(--accent)'} onclick={() => go(`t/${r.tileId}`)}>
        <span class="head">
          <span class="emoji" aria-hidden="true">{tr.icon ?? '•'}</span>
          <span class="name">{tr.name}<small>{detail(r)}</small></span>
          <span class="big">{fig[0]}<small>{fig[1]}</small></span>
        </span>
        <span class="bars" aria-hidden="true">
          {#each r.bars as n, i (i)}
            <span class="col">
              <span class="track"><i style:height="{n ? Math.max(8, (n / tallest(r)) * 100) : 3}%"></i></span>
              <span class="lab">{barLabel(i)}</span>
            </span>
          {/each}
        </span>
        <span class="small muted">{versus(r)}</span>
      </button>
    {:else}
      <p class="muted empty">{t('overview.empty')}</p>
    {/each}

    {#if highlights.length}
      <section aria-labelledby="highlights">
        <h3 id="highlights">{t('overview.highlights')}</h3>
        <ul class="card">
          {#each highlights as h (h.tileId + h.kind)}
            {const x = $derived(highlight(h))}
            <li>
              <span class="emoji" aria-hidden="true">{x.icon}</span>
              <span class="name">{x.title}<small>{x.text}</small></span>
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  {/if}
</div>

<style>
  .seg {
    display: flex;
    background: var(--surface-2);
    border-radius: 999px;
    padding: 3px;
  }
  .seg button {
    flex: 1;
    min-height: 44px;
    border: 0;
    background: none;
    border-radius: 999px;
    padding: 8px;
    font-weight: 700;
    cursor: pointer;
    color: var(--muted);
  }
  .seg button[aria-pressed='true'] {
    background: var(--surface);
    color: var(--text);
  }
  .nav {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-top: 8px;
  }
  .nav h2 {
    font-family: var(--font-display);
    font-size: 1.6rem;
    margin: 0;
  }
  .nav h2::first-letter {
    text-transform: uppercase;
  }
  .nav button:disabled {
    opacity: 0.25;
  }
  .span,
  .empty {
    text-align: center;
    margin-top: 0;
  }
  .chips {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    margin: 0 -16px 12px;
    padding: 2px 16px;
    scrollbar-width: none;
  }
  .chip {
    flex: none;
    min-height: 44px;
    border: 1px solid var(--border);
    background: var(--surface);
    border-radius: 999px;
    padding: 7px 14px;
    font-weight: 700;
    cursor: pointer;
    white-space: nowrap;
  }
  .chip small {
    display: inline;
    color: var(--muted);
    font-weight: 600;
    margin-left: 2px;
  }
  .chip.on small {
    color: inherit;
    opacity: 0.8;
  }
  .chip.on {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-text);
  }
  .tile {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
    margin-bottom: 10px;
    border: 0;
    text-align: left;
    cursor: pointer;
    background: color-mix(in srgb, var(--c) 11%, var(--surface));
  }
  .head,
  li {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .emoji {
    flex: none;
    width: 38px;
    height: 38px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 20px;
    background: var(--surface);
  }
  .name {
    flex: 1;
    min-width: 0;
    font-weight: 700;
    overflow-wrap: anywhere;
  }
  small {
    display: block;
    font-weight: 400;
    font-size: 0.8rem;
    color: var(--muted);
    font-family: var(--font-body);
  }
  .big {
    font-family: var(--font-display);
    font-size: 1.5rem;
    font-weight: 800;
    text-align: right;
    white-space: nowrap;
  }
  .bars {
    display: flex;
    gap: 3px;
  }
  .col {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  .track {
    display: flex;
    align-items: flex-end;
    width: 100%;
    height: 34px;
  }
  .track i {
    width: 100%;
    border-radius: 3px 3px 1px 1px;
    background: var(--c);
    opacity: 0.6;
  }
  .lab {
    font-size: 0.7rem;
    color: var(--muted);
  }
  h3 {
    font-family: var(--font-display);
    margin: 20px 4px 8px;
  }
  ul {
    list-style: none;
    margin: 0;
  }
  li {
    padding: 8px 0;
  }
  li + li {
    border-top: 1px solid var(--border);
  }
  li .emoji {
    background: var(--surface-2);
  }
</style>

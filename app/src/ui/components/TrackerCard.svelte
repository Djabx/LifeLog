<script lang="ts">
  import { acceptsManual, showsLogButton } from '../../lib/domain/logbutton';
  import { db } from '../../lib/db/client';
  import { fmtRelative, fmtShortDate, t, untilLabel } from '../../lib/i18n/index.svelte';
  import { figureOf } from '../../lib/figure';
  import { quickLog } from '../../lib/quicklog';
  import { tileSize } from '../../lib/domain/tile';
  import { toast, type TrackerView } from '../../lib/state.svelte';
  import { go } from '../../lib/router.svelte';
  import GoalBar from './GoalBar.svelte';
  import DisplayPicker from './DisplayPicker.svelte';
  import { formatDisplay, parseDisplay, type Display, type Unlock } from '../../lib/domain/display';
  import Tally from './Tally.svelte';

  import type { LifeEvent } from '../../lib/types';

  let {
    view,
    now,
    onlog,
    lifted = false,
  }: {
    view: TrackerView;
    now: number;
    /** Opens the entry dialog: a new event (done or planned), or one to complete. */
    onlog: (v: TrackerView, mode?: 'done' | 'plan' | 'stop', event?: LifeEvent) => void;
    lifted?: boolean;
  } = $props();
  const tr = $derived(view.tracker);
  const s = $derived(view.stats);
  const size = $derived(tileSize(tr, view.display));
  const wide = $derived(size === 'wide');
  /** Next planned event, shown as a countdown under the tile's main figure. */
  const next = $derived(view.upcoming[0] ?? null);
  /** The tile looks ahead: a countdown to the next planned event. */
  const ahead = $derived(view.display.kind === 'next');
  /** Span tracker (sleep, fasting): Start, then Stop. */
  const sp = $derived(view.span);
  const running = $derived(view.running);
  /** What the tile shows big, as chosen in the tracker form (or automatically). */
  const fig = $derived(figureOf(view, view.display, now, size));
  const tallyLabel = $derived(
    fig.tally
      ? t('detail.goal.progress', {
          current: fig.tally.current,
          target: fig.tally.target,
          when: t(`period.this.${fig.tally.period}`),
        })
      : '',
  );

  /** Planned events whose time came, still missing their measures. */
  const todo = $derived(view.todo[0] ?? null);

  // ---------- the « ▾ » menu next to +1 ----------
  let menu = $state<HTMLDialogElement>();
  let menuAt = $state({ left: 0, top: 0 });
  function openMenu(e: MouseEvent) {
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const width = 240;
    const left = Math.max(12, Math.min(r.right - width, innerWidth - width - 12));
    // Below the button, or above it when there is no room left under it.
    const below = r.bottom + 8;
    menuAt = { left, top: below + 280 > innerHeight ? Math.max(12, r.top - 8 - 280) : below };
    menu?.showModal();
  }
  function pick(mode: 'now' | 'done' | 'plan' | 'display') {
    menu?.close();
    if (mode === 'now') void log();
    else if (mode === 'display') sheet?.showModal();
    else onlog(view, mode);
  }

  // ---------- « Show on the tile… »: the display picker, applied right away ----------
  let sheet = $state<HTMLDialogElement>();
  /** The user's choice while it applies, null for Auto. */
  const chosen = $derived(tr.display && formatDisplay(view.display) === tr.display ? parseDisplay(tr.display) : null);
  /** A greyed-out choice: plan an event right here, or open the setting it needs in the form. */
  function unlock(u: Unlock) {
    sheet?.close();
    if (u === 'plan') onlog(view, 'plan');
    else go(`t/${tr.id}/edit?fold=${u === 'span' ? 'type' : u}`);
  }

  async function setDisplay(d: Display | null) {
    sheet?.close();
    const before = tr.display ?? null;
    const after = formatDisplay(d);
    if (after === before) return;
    await db.write('setDisplay', tr.id, after);
    toast(t('display.changed', { name: tr.name }), {
      icon: tr.icon ?? undefined,
      action: { label: t('common.undo'), run: () => void db.write('setDisplay', tr.id, before) },
    });
  }

  function log(e?: MouseEvent) {
    e?.stopPropagation();
    void quickLog(view, (mode, event) => onlog(view, mode, event));
  }
</script>

<article
  class="tracker {size}"
  class:has-todo={!!todo}
  class:lifted
  data-id={tr.id}
  style:--c={tr.color ?? 'var(--accent)'}
>
  <button class="body" onclick={() => go(`t/${tr.id}`)} aria-label={tr.name}>
    <span class="head">
      <span class="icon" aria-hidden="true">{tr.icon ?? '•'}</span>
      <span class="name">{tr.name}</span>
    </span>
    {#if size === 'small'}
      <span class="sub">
        {#if fig.live}<span class="dot" aria-hidden="true"></span>
        {/if}{#if !fig.none}<b class:lapsed={fig.lapsed}>{fig.small}</b>{:else}{fig.small}{/if}
      </span>
    {:else}
      {#if fig.live}<span class="live"><span class="dot" aria-hidden="true"></span>{fig.live}</span>{/if}
      {#if fig.tally}<Tally
          current={fig.tally.current}
          target={fig.tally.target}
          color="var(--c)"
          overColor="var(--bad)"
          label={tallyLabel}
        />{/if}
      <span class="big" class:none={fig.none} class:lapsed={fig.lapsed}>{fig.big}</span>
      {#if fig.sub}<span class="sub" class:lapsed={fig.lapsed}>{fig.sub}</span>{/if}
      {#if fig.bar !== undefined}<span
          class="runbar"
          role="progressbar"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow={Math.round(fig.bar * 100)}
        >
          <span style:width="{fig.bar * 100}%"></span>
        </span>{/if}
      {#if fig.spark}
        <svg class="spark" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
          {#each fig.spark as l, i (i)}<path d={l.d} style:stroke-opacity={l.faded ? 0.45 : 1} />{/each}
        </svg>
      {/if}
    {/if}
    {#if view.goal && !fig.tally && size !== 'small'}
      <GoalBar goal={view.goal} compact />
    {/if}
    {#if next && !todo && !ahead}
      {@const at = Date.parse(next.occurred_at)}
      <span class="next" title={next.note ?? undefined}>
        <span aria-hidden="true">📅</span>
        <span class="until">{untilLabel(at, now, size === 'small' ? 'bare' : 'short')}</span>{#if size !== 'small'}<span
            class="when"
          >
            · {next.note || fmtShortDate(at, now)}
          </span>{/if}
      </span>
    {/if}
  </button>
  {#if todo}
    <button class="todo" onclick={() => onlog(view, 'done', todo)} aria-label="{t('todo.chip')} · {tr.name}">
      <span aria-hidden="true">✍️</span>
      {#if size !== 'small'}<span class="until">{t('todo.chip')}</span>{/if}{#if size !== 'small'}<span class="when">
          · {fmtRelative(Date.parse(todo.occurred_at), now)}
        </span>{/if}
    </button>
  {/if}
  {#if !showsLogButton(tr)}
    <!-- Fed by external data, or the +1 button is switched off: nothing to press (the display choice is in the tracker's settings). -->
  {:else}
    <span class="split">
      {#if sp}
        <button class="log" onclick={log} aria-label="{running ? t('span.stop') : t('span.start')} · {tr.name}">
          {running ? '⏹' : '▶'}{#if size !== 'small'}{' '}{running ? t('span.stop') : t('span.start')}{/if}
        </button>
      {:else}
        <button class="log" onclick={log} aria-label="{t('dash.log')} {tr.name}">{t('dash.log')}</button>
      {/if}
      <button class="log more" onclick={openMenu} aria-label={t('menu.more', { name: tr.name })} aria-haspopup="menu">
        ▾
      </button>
    </span>
  {/if}
</article>

<dialog
  bind:this={menu}
  class="menu"
  style:left="{menuAt.left}px"
  style:top="{menuAt.top}px"
  onclick={(e) => {
    if (e.target === menu) menu?.close();
  }}
>
  <div role="menu" aria-label={tr.name}>
    {#if acceptsManual(tr)}
      <button role="menuitem" onclick={() => pick('now')}>
        <span aria-hidden="true">{sp ? (running ? '⏹' : '▶') : '⚡'}</span><span>
          {sp ? (running ? t('span.stop') : t('span.start')) : t('menu.now')}<small>
            {sp ? t('menu.now') : t('menu.nowHelp')}
          </small>
        </span>
      </button>
      <button role="menuitem" onclick={() => pick('done')}>
        <span aria-hidden="true">🕘</span><span>{t('menu.earlier')}<small>{t('menu.earlierHelp')}</small></span>
      </button>
      <button role="menuitem" onclick={() => pick('plan')}>
        <span aria-hidden="true">📅</span><span>{t('menu.plan')}<small>{t('menu.planHelp')}</small></span>
      </button>
      <hr />
    {/if}
    <button role="menuitem" onclick={() => pick('display')}>
      <span aria-hidden="true">👁️</span><span>{t('menu.display')}<small>{t('menu.displayHelp')}</small></span>
    </button>
  </div>
</dialog>

<dialog
  bind:this={sheet}
  class="sheet"
  aria-labelledby="display-{tr.id}"
  onclick={(e) => {
    if (e.target === sheet) sheet?.close();
  }}
>
  <div class="sheet-body">
    <span class="grab" aria-hidden="true"></span>
    <h2 id="display-{tr.id}">{tr.icon ?? ''} {t('display.title')}</h2>
    <p class="small muted">{t('display.sheetHelp')}</p>
    <DisplayPicker {view} value={chosen} {now} onpick={setDisplay} onunlock={unlock} canPlan />
    <p class="more">
      <a
        href="#/t/{tr.id}/edit"
        onclick={(e) => {
          e.preventDefault();
          sheet?.close();
          go(`t/${tr.id}/edit`);
        }}
      >
        {t('display.more')}
      </a>
    </p>
  </div>
</dialog>

<style>
  .tracker {
    --tint: color-mix(in srgb, var(--c) 16%, var(--surface));
    display: grid;
    grid-template-rows: 1fr;
    grid-auto-rows: auto;
    gap: 10px;
    padding: 14px;
    min-width: 0;
    border-radius: var(--radius);
    background: var(--tint);
    transition: transform 0.15s;
  }
  /* Long press: a floating copy of the tile lifts and follows the finger (see Dashboard). */
  .tracker {
    -webkit-touch-callout: none;
    user-select: none;
  }
  .tracker.lifted {
    transform: scale(1.05) rotate(-1.5deg);
    box-shadow:
      0 4px 10px rgb(20 10 60 / 0.12),
      0 20px 44px color-mix(in srgb, var(--c) 45%, transparent);
  }
  /* The place in the grid (columns, rows) is given by Dashboard. */
  .tracker.small {
    padding: 12px;
    gap: 8px;
  }
  .tracker.wide {
    grid-template-rows: none;
    grid-template-columns: 1fr auto;
    align-items: center;
  }
  .wide .body {
    grid-column: 1;
    grid-row: 1;
  }
  .small .head {
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }
  .small .name {
    font-size: 0.9rem;
    max-width: 100%;
  }
  .small .log {
    min-height: 34px;
    min-width: 52px;
    padding: 0 12px;
    font-size: 0.9rem;
  }
  .tall .body {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .tall .body .big {
    margin-top: auto;
  }
  .tall :global(.tally) {
    height: 34px;
  }
  .spark {
    width: 100%;
    height: 40px;
    fill: none;
    stroke: var(--c);
    stroke-width: 2.5;
    stroke-linejoin: round;
    stroke-linecap: round;
    vector-effect: non-scaling-stroke;
  }
  .spark path {
    vector-effect: non-scaling-stroke;
  }
  .body {
    min-width: 0;
    text-align: left;
    border: 0;
    background: none;
    cursor: pointer;
    padding: 0;
    display: grid;
    gap: 6px;
    align-content: start;
    color: inherit;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .icon {
    flex: none;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--surface);
    font-size: 1.15rem;
  }
  .name {
    font-weight: 700;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .big {
    font-family: var(--font-display);
    font-size: 1.45rem;
    font-weight: 800;
    line-height: 1.1;
    letter-spacing: -0.02em;
  }
  .wide .big {
    font-size: 2rem;
  }
  .live {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.8rem;
    font-weight: 700;
    color: color-mix(in srgb, var(--c) 70%, var(--text));
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--c);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--c) 25%, transparent);
    animation: pulse 2s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      box-shadow: 0 0 0 1px color-mix(in srgb, var(--c) 25%, transparent);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .dot {
      animation: none;
    }
  }
  .big.none {
    font-size: 1.15rem;
    color: var(--muted);
  }
  .sub {
    color: var(--muted);
    font-size: 0.8rem;
  }
  .runbar {
    display: block;
    height: 6px;
    border-radius: 3px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    overflow: hidden;
  }
  .runbar > span {
    display: block;
    height: 100%;
    border-radius: 3px;
    background: var(--c);
  }
  /* A habit to keep up, left aside: the figure and its line take the alert color. */
  .lapsed {
    color: var(--bad);
  }
  .sub.lapsed {
    font-weight: 700;
  }
  .next {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    justify-self: start;
    max-width: 100%;
    padding: 3px 10px 3px 8px;
    border-radius: 999px;
    font-size: 0.8rem;
    white-space: nowrap;
    background: color-mix(in srgb, var(--c) 14%, var(--surface));
    border: 1px dashed color-mix(in srgb, var(--c) 55%, transparent);
  }
  .small .next {
    padding: 2px 8px 2px 6px;
    gap: 4px;
  }
  .next .until {
    flex: none;
    font-weight: 700;
  }
  .next .when {
    min-width: 0;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .split {
    display: inline-flex;
    justify-self: start;
    align-self: end;
  }
  .wide .split {
    grid-row: 1;
    grid-column: 2;
    align-self: center;
  }
  .wide.has-todo .split {
    grid-row: 1 / span 2;
  }
  .split .log:first-child {
    border-radius: 999px 0 0 999px;
    padding-right: 12px;
  }
  .split .log.more {
    min-width: 0;
    padding: 0 12px 0 9px;
    border-radius: 0 999px 999px 0;
    border-left: 1px solid rgb(255 255 255 / 0.35);
    font-size: 0.85rem;
  }
  .small .split .log.more {
    min-width: 0;
    padding: 0 9px 0 7px;
  }
  /* Fed from outside: only the menu, as a quiet round button. */
  .todo {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    justify-self: start;
    max-width: 100%;
    cursor: pointer;
    color: inherit;
    font: inherit;
    padding: 3px 10px 3px 8px;
    border-radius: 999px;
    font-size: 0.8rem;
    white-space: nowrap;
    background: #fff4d6;
    border: 1px solid #f2c24b;
    color: #5c3d00;
  }
  .wide .todo {
    grid-column: 1;
    grid-row: 2;
  }
  .todo .until {
    flex: none;
    font-weight: 700;
  }
  .todo .when {
    min-width: 0;
    opacity: 0.8;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .menu {
    position: fixed;
    margin: 0;
    width: 240px;
    padding: 6px;
    border: 0;
    border-radius: 18px;
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 12px 40px rgb(20 10 60 / 0.25);
  }
  .menu::backdrop {
    background: rgb(20 10 60 / 0.25);
  }
  .menu button {
    display: flex;
    gap: 12px;
    align-items: center;
    width: 100%;
    padding: 11px 12px;
    border: 0;
    border-radius: 12px;
    background: none;
    color: inherit;
    font: inherit;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }
  .menu button:hover,
  .menu button:focus-visible {
    background: var(--surface-2);
  }
  .menu hr {
    border: 0;
    border-top: 1px solid var(--border);
    margin: 4px 8px;
  }
  .sheet {
    position: fixed;
    inset: auto 0 0 0;
    margin: 0 auto;
    width: 100%;
    max-width: 560px;
    max-height: 88dvh;
    padding: 0;
    border: 0;
    border-radius: 26px 26px 0 0;
    background: var(--bg);
    color: var(--text);
    overflow: auto;
  }
  .sheet::backdrop {
    background: rgb(20 10 60 / 0.35);
  }
  .sheet-body {
    padding: 10px 16px calc(20px + env(safe-area-inset-bottom));
  }
  .grab {
    display: block;
    width: 40px;
    height: 5px;
    border-radius: 3px;
    background: var(--border);
    margin: 0 auto 12px;
  }
  .sheet h2 {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1.3rem;
  }
  .sheet p {
    margin: 4px 0 12px;
  }
  .sheet .more {
    text-align: center;
    margin: 14px 0 0;
  }
  .menu small {
    display: block;
    font-weight: 400;
    color: var(--muted);
    font-size: 0.78rem;
  }
  .log {
    justify-self: start;
    border: 0;
    cursor: pointer;
    border-radius: 999px;
    min-height: 40px;
    min-width: 64px;
    padding: 0 16px;
    background: var(--c);
    color: #fff;
    color: lch(from var(--c) calc((68 - l) * 100) 0 0);
    font-family: var(--font-display);
    font-size: 1rem;
    font-weight: 800;
    box-shadow: 0 2px 8px color-mix(in srgb, var(--c) 35%, transparent);
  }
  .wide .log {
    min-height: 52px;
    min-width: 72px;
    font-size: 1.15rem;
  }
  .log:hover {
    filter: brightness(1.08);
  }
  .log:active {
    transform: scale(0.94);
  }
</style>

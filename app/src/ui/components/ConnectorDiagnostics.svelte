<script lang="ts">
  import { lastError } from '../../lib/server-errors';
  import { t, fmtDateTime } from '../../lib/i18n/index.svelte';
  import type { Key } from '../../lib/i18n/fr';
  import type { Manifest } from '../../lib/connectors/manifest';
  import { toast } from '../../lib/state.svelte';
  import { api } from '../../lib/sync/client';

  /**
   * The diagnostic panel of a connector account, the same for every connector: the last readings the
   * server noted (when, how long, entries added, the error) and the lists the connector reports and
   * its manifest declares in `diagnostics` (e.g. the games in error).
   */
  interface Item {
    label: string;
    sub?: string;
    status?: string;
  }
  interface Reading {
    id: string;
    at: string;
    duration_ms: number;
    ok: boolean;
    added: number;
    error: string | null;
    details: Record<string, { total: number; items: Item[] }> | null;
  }
  let {
    m,
    account,
    tiles = [],
    figures = '',
    onreread,
  }: {
    m: Manifest;
    account: { id: string; name: string };
    /** The names of the tiles the account feeds. */
    tiles?: string[];
    /** The account's figures worded by its manifest (« 5 repos read · 1006 commits »), kept here rather than on its line. */
    figures?: string;
    onreread?: () => void;
  } = $props();

  let readings = $state<Reading[] | null>(null);
  let failed = $state(false);
  let tab = $state<'details' | 'history'>('details');

  async function load() {
    failed = false;
    try {
      readings = (await api<{ readings: Reading[] }>(`/api/v1/connectors/${m.id}/accounts/${account.id}/diagnostics`))
        .readings;
    } catch {
      failed = true;
    }
  }
  $effect(() => {
    void account.id;
    void load();
  });

  const took = (ms: number) => (ms < 60_000 ? t('diag.under') : t('diag.minutes', { n: Math.round(ms / 60_000) }));
  const outcome = (r: Reading) => (r.ok ? t('diag.ok') : t('diag.failed', { error: lastError(r.error) ?? '' }));
  const last = $derived(readings?.[0] ?? null);
  const lists = $derived(
    (m.diagnostics ?? []).map((d) => ({ ...d, ...(last?.details?.[d.key] ?? { total: 0, items: [] }) })),
  );
  const itemText = (i: Item) => [i.label, i.sub, i.status].filter(Boolean).join(' · ');

  /** The report, as plain text to paste in an issue: only what the panel shows. */
  function report(): string {
    const out = [`${m.id} · ${account.name}`];
    if (last) {
      out.push(`${fmtDateTime(last.at)} · ${took(last.duration_ms)} · ${outcome(last)}`);
      for (const l of lists) {
        out.push('', `${t(l.title as Key)} (${l.total})`, ...l.items.map((i) => `- ${itemText(i)}`));
      }
    }
    out.push('', t('diag.history'));
    for (const r of readings ?? []) {
      out.push(`${fmtDateTime(r.at)} · ${took(r.duration_ms)} · ${t('diag.entries', { n: r.added })} · ${outcome(r)}`);
    }
    return out.join('\n');
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(report());
      toast(t('diag.copied'));
    } catch {
      toast(t('diag.copyFailed'));
    }
  }
</script>

<div class="diag">
  {#if figures}<p class="small">{figures}</p>{/if}
  {#if failed}
    <p class="small muted">{navigator.onLine === false ? t('diag.offline') : t('diag.unavailable')}</p>
    <div class="row">
      <button class="btn small" onclick={() => void load()}>{t('diag.retry')}</button>
    </div>
  {:else if !readings}
    <p class="small muted">{t('diag.loading')}</p>
  {:else}
    <div class="row">
      {#each ['details', 'history'] as const as k (k)}
        <button class={['chip', { on: tab === k }]} aria-pressed={tab === k} onclick={() => (tab = k)}>
          {t(`diag.${k}`)}
        </button>
      {/each}
    </div>
    {#if tab === 'details'}
      {#if last}
        <p class="small">
          {t('diag.last', { when: fmtDateTime(last.at), took: took(last.duration_ms), added: last.added })}<br />
          <span class={{ danger: !last.ok }}>{outcome(last)}</span>
        </p>
      {:else}
        <p class="small muted">{t('diag.never')}</p>
      {/if}
      <p class="small muted">{tiles.length ? t('diag.feeds', { tiles: tiles.join(', ') }) : t('diag.noFeeds')}</p>
      {#each lists as l (l.key)}
        <section>
          <h4 class={l.tone ?? 'info'}>{t(l.title as Key)} ({l.total})</h4>
          {#if l.items.length}
            <ul class="items">
              {#each l.items as i, n (n)}<li>
                  {i.label}{#if i.sub}<span class="muted">{' · ' + i.sub}</span>{/if}{#if i.status}<strong
                      class="status"
                    >
                      {' · ' + i.status}
                    </strong>{/if}
                </li>{/each}
              {#if l.total > l.items.length}<li class="muted">
                  {t('diag.more', { n: l.total - l.items.length })}
                </li>{/if}
            </ul>
          {:else}<p class="small muted">{t('diag.empty')}</p>{/if}
        </section>
      {/each}
    {:else}
      <p class="small muted">{t('diag.historyNote')}</p>
      {#if readings.length}
        <ol class="timeline">
          {#each readings as r (r.id)}
            <li class={{ bad: !r.ok }}>
              <strong>{fmtDateTime(r.at)}</strong> · {took(r.duration_ms)} · {t('diag.entries', { n: r.added })}
              <br /><span class={['small', { danger: !r.ok }]}>{outcome(r)}</span>
            </li>
          {/each}
        </ol>
      {:else}<p class="small muted">{t('diag.noHistory')}</p>{/if}
    {/if}
    <div class="row">
      <button class="btn small" onclick={() => onreread?.()}>{t('diag.reread')}</button>
      <button class="btn small" onclick={copy}>{t('diag.copy')}</button>
    </div>
  {/if}
</div>

<style>
  .diag {
    display: grid;
    /* One column that may be narrower than its longest word (an address): without minmax the
       column grows to it and the panel overflows the screen. */
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
    min-width: 0;
    /* A page wider than the screen makes iOS Safari inflate the text. */
    -webkit-text-size-adjust: 100%;
    text-size-adjust: 100%;
    overflow-wrap: anywhere;
  }
  .row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .chip {
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 0 14px;
    /* 44 px hit area (ADR 0054). */
    min-height: 44px;
    font: inherit;
    font-size: 0.85rem;
    background: var(--surface);
    color: inherit;
    cursor: pointer;
  }
  .chip.on {
    background: var(--accent);
    color: var(--accent-text);
    border-color: var(--accent);
  }
  p {
    margin: 0;
  }
  h4 {
    margin: 4px 0;
    font-size: 0.85rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  h4.error {
    color: var(--bad);
  }
  h4.warn {
    color: var(--warn);
  }
  .items {
    margin: 0;
    padding: 0;
    list-style: none;
    max-height: 14rem;
    overflow: auto;
    font-size: 0.9rem;
  }
  .items li {
    padding: 4px 0;
    border-bottom: 1px dashed var(--border);
  }
  .status {
    color: var(--bad);
  }
  .timeline {
    margin: 0;
    padding: 0 0 0 14px;
    border-left: 2px solid var(--border);
    list-style: none;
    display: grid;
    gap: 6px;
  }
  .danger {
    color: var(--bad);
  }
</style>

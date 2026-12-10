<script lang="ts">
  import { db } from '../../lib/db/client';
  import { fmtDateTime, t } from '../../lib/i18n/index.svelte';
  import { app } from '../../lib/state.svelte';
  import { chosenLook, lookOf, setLook } from '../../lib/sources.svelte';
  import SourceLookForm from './SourceLookForm.svelte';

  /**
   * What the file imports (Apple Health, Strava export, GPS files) have brought: unlike the live
   * accounts, nothing is read again by itself, so each line says when the last import was.
   */
  let rows = $state<{ kind: string; count: number; last: string | null }[]>([]);
  $effect(() => {
    void app.rev;
    void db.call('importSummary').then((r) => (rows = r)).catch(() => {});
  });
  const KINDS = [
    { kind: 'health', icon: '❤️', label: 'health.origin' },
    { kind: 'strava', icon: '🚴', label: 'strava.origin' },
    { kind: 'trace', icon: '🗺️', label: 'trace.origin' },
  ] as const;
  const of = (kind: string) => rows.find((r) => r.kind === kind);
  /** The source whose name and icon are being changed. */
  let looking = $state<string | null>(null);
</script>

{#snippet line(k: { kind: string; icon: string; label: 'health.origin' | 'strava.origin' | 'trace.origin' | 'origin.hand' }, sub: string)}
  <li>
    <div class="row">
      <span aria-hidden="true">{lookOf(k.kind)?.icon || k.icon}</span>
      <span class="grow"><strong>{lookOf(k.kind)?.label || t(k.label)}</strong>{#if sub}<br /><span class="small muted">{sub}</span>{/if}</span>
      <button class="btn small" aria-expanded={looking === k.kind} onclick={() => (looking = looking === k.kind ? null : k.kind)}>🎨 {t('look.edit')}</button>
    </div>
    {#if looking === k.kind}
      <SourceLookForm name={chosenLook(k.kind)?.name ?? null} icon={chosenLook(k.kind)?.icon ?? null} defaultName={t(k.label)} defaultIcon={k.icon} onsave={async (n, i) => { await setLook(k.kind, n, i); looking = null; }} oncancel={() => (looking = null)} />
    {/if}
  </li>
{/snippet}

<h3 class="head">{t('accounts.imported')}</h3>
<p class="small muted" style="margin:0 0 8px">{t('accounts.imported.help')}</p>
<ul class="list card imported">
  {#each KINDS as k (k.kind)}
    {@const r = of(k.kind)}
    {@render line(k, r?.last ? t('accounts.imported.last', { when: fmtDateTime(r.last), n: r.count }) : t('accounts.imported.never'))}
  {/each}
</ul>
<h3 class="head">{t('accounts.typed')}</h3>
<ul class="list card imported">
  {@render line({ kind: 'hand', icon: '✍️', label: 'origin.hand' }, '')}
</ul>

<style>
  .head { margin: 18px 0 4px; font-size: 1rem; }
  .imported { padding: 0 16px; }
  .imported li { display: grid; gap: 8px; padding: 10px 0; }
  .imported .row { display: flex; gap: 10px; align-items: center; }
</style>

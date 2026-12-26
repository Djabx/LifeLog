<script lang="ts">
  import { db } from '../../lib/db/client';
  import { fmtDateTime, t } from '../../lib/i18n/index.svelte';
  import { app } from '../../lib/state.svelte';
  import { lookOf } from '../../lib/sources.svelte';
  import { byPriority } from '../../lib/connectors/manifest';
  import type { Key } from '../../lib/i18n/fr';
  import SourceRow from './SourceRow.svelte';

  /**
   * What the file imports (Apple Health, Strava export, GPS files) have brought, and what is typed by
   * hand: unlike the live accounts, nothing is read again by itself, so each line says when the last
   * import was.
   */
  let rows = $state<{ kind: string; count: number; last: string | null; tiles: string[] }[]>([]);
  $effect(() => {
    void app.rev;
    void db
      .call('importSummary')
      .then((r) => (rows = r))
      .catch(() => {});
  });
  /** The connectors that only import files, as their manifests say, with their icon and name. */
  const KINDS = byPriority()
    .filter((m) => m.origin && m.kinds.length === 1 && m.kinds[0] === 'import')
    .map((m) => ({ kind: m.id, icon: m.icon, label: m.origin as Key }));
  const of = (kind: string) => rows.find((r) => r.kind === kind);
  const feedsOf = (kind: string) =>
    (of(kind)?.tiles ?? []).flatMap((id) => {
      const tr = app.tiles.find((x) => x.id === id);
      return tr ? [{ id, name: tr.name }] : [];
    });
</script>

<h3 class="head">{t('accounts.imported')}</h3>
<p class="small muted" style="margin:0 0 8px">{t('accounts.imported.help')}</p>
<ul class="list card imported">
  {#each KINDS as k (k.kind)}
    {const r = $derived(of(k.kind))}
    <SourceRow
      lookKey={k.kind}
      icon={lookOf(k.kind)?.icon || k.icon}
      name={lookOf(k.kind)?.label || t(k.label)}
      sub={r?.last
        ? t('accounts.imported.last', { when: fmtDateTime(r.last), n: r.count })
        : t('accounts.imported.never')}
      feeds={feedsOf(k.kind)}
      defaultName={t(k.label)}
      defaultIcon={k.icon}
    >
      {#snippet settings()}
        <p class="small muted" style="margin:0">{t('source.settings.import')}</p>
      {/snippet}
    </SourceRow>
  {/each}
</ul>
<h3 class="head">{t('accounts.typed')}</h3>
<ul class="list card imported">
  <SourceRow
    lookKey="hand"
    icon={lookOf('hand')?.icon || '✍️'}
    name={lookOf('hand')?.label || t('origin.hand')}
    defaultName={t('origin.hand')}
    defaultIcon="✍️"
  />
</ul>

<style>
  .head {
    margin: 18px 0 4px;
    font-size: 1rem;
  }
  .imported {
    padding: 0 16px;
  }
</style>

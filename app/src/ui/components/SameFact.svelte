<script lang="ts">
  import { db } from '../../lib/db/client';
  import { app } from '../../lib/state.svelte';
  import { fmtDateTime, t } from '../../lib/i18n/index.svelte';
  import { originOf } from '../../lib/origin';
  import { lookOf } from '../../lib/sources.svelte';
  import type { ForgeKind } from '../../lib/forges';
  import type { LifeEvent } from '../../lib/types';

  let { eventId }: { eventId: string } = $props();

  let linked = $state<LifeEvent[]>([]);
  let near = $state<LifeEvent[]>([]);

  $effect(() => {
    void app.rev;
    const id = eventId;
    void Promise.all([db.call('linkedEvents', id), db.call('linkCandidates', id)]).then(([l, n]) => {
      if (id !== eventId) return;
      linked = l;
      near = n;
    });
  });

  const where = (e: LifeEvent) => {
    const o = originOf({ source: e.source ?? null }, (k: ForgeKind) => t(`forge.kind.${k}`), lookOf);
    return `${o.icon} ${o.label}`.trim();
  };
  const label = (e: LifeEvent) => `${fmtDateTime(Date.parse(e.occurred_at))} · ${where(e)}`;
</script>

{#if linked.length || near.length}
  <section class="same" aria-label={t('same.title')}>
    <strong>{t('same.title')}</strong>
    <p class="muted hint">{t('same.hint')}</p>
    <ul>
      {#each linked as e (e.id)}
        <li>
          <span>{label(e)}</span>
          <button type="button" class="btn" onclick={() => db.write('unlinkEvent', e.id)}>
            {t('same.unlink')}
          </button>
        </li>
      {/each}
      {#each near as e (e.id)}
        <li>
          <span>{label(e)}</span>
          <button
            type="button"
            class="btn"
            aria-label={t('same.linkWith', { what: label(e) })}
            onclick={() => db.write('linkEvents', eventId, e.id)}
          >
            {t('same.link')}
          </button>
        </li>
      {/each}
    </ul>
  </section>
{/if}

<style>
  .same {
    margin: 12px 0;
  }
  .hint {
    margin: 2px 0 6px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 6px;
  }
  li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
</style>

<script lang="ts">
  /**
   * An import brought tiles that were erased for good. Lets the person choose which ones to bring
   * back: lifting an erasure is propagated to the other devices and the server.
   */
  import { t } from '../../lib/i18n/index.svelte';
  import type { ErasedGroup } from '../../lib/types';

  interface Props {
    groups: ErasedGroup[];
    busy?: boolean;
    onrestore: (ids: string[]) => void;
    oncancel: () => void;
  }
  let { groups, busy = false, onrestore, oncancel }: Props = $props();

  // svelte-ignore state_referenced_locally
  let chosen = $state<Record<string, boolean>>(Object.fromEntries(groups.map((g) => [g.tile_id, true])));
  const ids = $derived(groups.filter((g) => chosen[g.tile_id]).flatMap((g) => g.ids));
</script>

<section class="restore" aria-label={t('settings.restore.title')}>
  <h3>{t('settings.restore.title')}</h3>
  <p class="small muted">{t('settings.restore.help')}</p>
  <ul>
    {#each groups as g (g.tile_id)}
      <li>
        <label>
          <input type="checkbox" bind:checked={chosen[g.tile_id]} />
          <b>{g.name || g.tile_id}</b>
          <span class="small muted">{t('settings.restore.events', { n: g.events })}</span>
        </label>
      </li>
    {/each}
  </ul>
  <div class="row">
    <button class="btn" disabled={busy || ids.length === 0} onclick={() => onrestore(ids)}>
      {t('settings.restore.go')}
    </button>
    <button class="btn" disabled={busy} onclick={oncancel}>{t('settings.restore.cancel')}</button>
  </div>
</section>

<style>
  .restore {
    border: 1px dashed var(--border, #8884);
    border-radius: 12px;
    padding: 0.75rem 1rem;
    margin: 0.75rem 0;
  }
  ul {
    list-style: none;
    padding: 0;
    margin: 0.5rem 0;
  }
  li label {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    padding: 0.25rem 0;
  }
  .row {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
  }
</style>

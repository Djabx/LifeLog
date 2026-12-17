<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import { api } from '../../lib/sync/client';
  import { toast } from '../../lib/state.svelte';

  /**
   * How often the server reads the accounts of one kind of source (a forge, Steam…: the connector's id): the
   * connector's own rhythm, or a longer wait chosen here. It applies to every account of the kind.
   */
  let { kind }: { kind: string } = $props();

  /** Minutes; 0 is the connector's own rhythm. */
  const CHOICES = [0, 60, 120, 180, 240, 360, 720, 1440];
  let every = $state(0);
  let loaded = $state(false);

  const label = (min: number) =>
    min === 0 ? t('read.default') : min < 1440 ? t('read.hours', { n: min / 60 }) : t('read.day');

  $effect(() => {
    void api<{ schedules: { kind: string; every_min: number }[] }>('/api/v1/schedules')
      .then((r) => {
        every = r.schedules.find((s) => s.kind === kind)?.every_min ?? 0;
        loaded = true;
      })
      .catch(() => {
        /* offline, or an older server: the control stays out */
      });
  });

  async function choose(min: number) {
    const before = every;
    every = min;
    try {
      await api(`/api/v1/schedules/${kind}`, { method: 'PUT', json: { every_min: min || null } });
    } catch (e) {
      every = before;
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    }
  }
</script>

{#if loaded}
  <label class="every small">
    {t('read.every')}
    <select value={every} onchange={(e) => choose(Number(e.currentTarget.value))}>
      {#each CHOICES as c (c)}
        <option value={c}>{label(c)}</option>
      {/each}
    </select>
  </label>
{/if}

<style>
  .every {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-basis: 100%;
  }
</style>

<script lang="ts">
  /** « Try with demo data »: shared by the empty home and Settings > Data. Not offered once signed in (it would go to the server). */
  import { t } from '../../lib/i18n/index.svelte';
  import { db } from '../../lib/db/client';
  import { demoData } from '../../lib/demo';
  import { refresh, toast } from '../../lib/state.svelte';
  import { sync } from '../../lib/sync/sync.svelte';

  let loading = $state(false);
  async function demo() {
    loading = true;
    try {
      // Months of history at once: its trophies are not news, so no « unlocked » toasts.
      await db.call('loadDemo', demoData());
      await refresh(false);
      toast(t('home.demoLoaded'), { icon: '✨' });
    } finally {
      loading = false;
    }
  }
</script>

{#if !sync.user}
  <section class="demo">
    <button class="btn" onclick={demo} disabled={loading}>✨ {t('home.demo')}</button>
    <p class="small muted">{t('home.demoHelp')}</p>
  </section>
{/if}

<style>
  .demo {
    display: grid;
    justify-items: center;
    gap: 8px;
    text-align: center;
  }
  .demo p {
    margin: 0;
  }
</style>

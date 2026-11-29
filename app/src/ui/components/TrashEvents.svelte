<script lang="ts">
  import { db } from '../../lib/db/client';
  import { TRASH_DAYS } from '../../lib/db/store';
  import { fmtDate, fmtDateTime, t } from '../../lib/i18n/index.svelte';
  import { toast } from '../../lib/state.svelte';
  import type { DeletedEvent } from '../../lib/db/store';

  /**
   * Événements à la corbeille, restaurables ou effaçables un par un. Dans la corbeille
   * générale, chaque ligne nomme son compteur ; dans celle d'un compteur, seulement la date.
   */
  let { events, withTracker = true }: { events: DeletedEvent[]; withTracker?: boolean } = $props();

  const purgeDate = (deletedAt: string) => new Date(Date.parse(deletedAt) + TRASH_DAYS * 86_400_000).toISOString();
</script>

<ul class="list">
  {#each events as ev (ev.id)}
    <li class="row" style="padding:8px 0">
      <div class="grow">
        <div>{#if withTracker}{ev.tracker_icon ?? ''} {ev.tracker_name} · {/if}{fmtDateTime(ev.occurred_at)}</div>
        {#if ev.note}<div class="small note">{ev.note}</div>{/if}
        <div class="small muted">{t('settings.trash.eventMeta', { date: fmtDate(ev.deleted_at!), purge: fmtDate(purgeDate(ev.deleted_at!)) })}</div>
      </div>
      <div class="trash-actions">
        <button
          type="button"
          class="btn small"
          onclick={async () => {
            await db.write('restoreEvent', ev.id);
            toast(t('settings.trash.eventRestored'), { icon: '♻️' });
          }}>{t('settings.trash.restore')}</button>
        <button
          type="button"
          class="btn small danger"
          onclick={async () => {
            if (!confirm(t('settings.trash.eventPurgeConfirm'))) return;
            await db.write('purgeEvent', ev.id);
            toast(t('settings.trash.eventPurged'), { icon: '🔥' });
          }}>{t('settings.trash.purge')}</button>
      </div>
    </li>
  {/each}
</ul>

<style>
  .trash-actions { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
  .note { overflow-wrap: anywhere; }
</style>

<script lang="ts">
  import { confirmAction } from '../../lib/confirm.svelte';
  import { db } from '../../lib/db/client';
  import { purgeDate } from '../../lib/db/store';
  import { fmtDate, fmtDateTime, t } from '../../lib/i18n/index.svelte';
  import { toast } from '../../lib/state.svelte';
  import type { DeletedEvent } from '../../lib/db/store';

  /**
   * Events in the trash, restorable or erasable one by one. In the general
   * trash, each row names its tile; in a tile's own trash, only the date.
   */
  let { events, withTile = true }: { events: DeletedEvent[]; withTile?: boolean } = $props();
</script>

<ul class="list">
  {#each events as ev (ev.id)}
    <li class="row" style="padding:8px 0">
      <div class="grow">
        <div>
          {#if withTile}{ev.tile_icon ?? ''} {ev.tile_name} ·
          {/if}{fmtDateTime(ev.occurred_at)}
        </div>
        {#if ev.note}<div class="small note">{ev.note}</div>{/if}
        <div class="small muted">
          {t('settings.trash.eventMeta', { date: fmtDate(ev.deleted_at!), purge: fmtDate(purgeDate(ev.deleted_at!)) })}
        </div>
      </div>
      <div class="trash-actions">
        <button
          type="button"
          class="btn small"
          onclick={async () => {
            await db.write('restoreEvent', ev.id);
            toast(t('settings.trash.eventRestored'), { icon: '♻️' });
          }}
        >
          {t('settings.trash.restore')}
        </button>
        <button
          type="button"
          class="btn small danger"
          onclick={async () => {
            if (!(await confirmAction(t('settings.trash.eventPurgeConfirm'), t('settings.trash.purge')))) return;
            await db.write('purgeEvent', ev.id);
            toast(t('settings.trash.eventPurged'), { icon: '🔥' });
          }}
        >
          {t('settings.trash.purge')}
        </button>
      </div>
    </li>
  {/each}
</ul>

<style>
  .trash-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    justify-content: flex-end;
  }
  .note {
    overflow-wrap: anywhere;
  }
</style>

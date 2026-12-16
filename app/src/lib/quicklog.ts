import { db } from './db/client';
import { startSpan, stopSpan } from './spans';
import { t } from './i18n/index.svelte';
import { toast, type TileView } from './state.svelte';
import type { LifeEvent } from './types';
import { requiredFields } from './domain/rating';

/**
 * The +1 of a tile, from a tile or a row. A period starts or stops; a tile with measures (star ratings aside)
 * asks for them through `ask`; otherwise the entry is saved right away, with an undo.
 */
export async function quickLog(view: TileView, ask: (mode?: 'stop', event?: LifeEvent) => void): Promise<void> {
  const tr = view.tile;
  if (view.span) {
    const running = view.running;
    if (running && requiredFields(view.fields).length) ask('stop', running);
    else if (running) await stopSpan(tr, running);
    else await startSpan(tr);
    return;
  }
  if (requiredFields(view.fields).length) {
    ask();
    return;
  }
  const ev = await db.write('saveEvent', { tile_id: tr.id });
  navigator.vibrate?.(20);
  toast(t('dash.logged', { name: tr.name }), {
    icon: tr.icon ?? undefined,
    action: { label: t('common.undo'), run: () => void db.write('deleteEvent', ev.id) },
  });
}

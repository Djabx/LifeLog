import type { Store } from '@app/lib/db/store';
import type { Row } from '@app/lib/types';
import { readSource, type CalendarImportSummary, type CalendarItem, type EventSource } from './ics';

const nowIso = () => new Date().toISOString();

/**
 * Brings the events of a calendar file into a tile (see `connectors/calendar/app/ics.ts`). The calendar owns
 * the date, the end (span tiles) and the note while nobody edited it; measures and a
 * note written in LifeLog stay. A cancelled future event goes to the trash, and an event
 * in the trash stays there. Events missing from the file are left alone: a file may hold
 * only part of a calendar.
 */
export function importCalendar(
  store: Store,
  tileId: string,
  cal: string,
  items: CalendarItem[],
  now = Date.now(),
): CalendarImportSummary {
  const tile = store.liveTile(tileId);
  const span = !!tile.span;
  const sum: CalendarImportSummary = { added: 0, updated: 0, removed: 0, upcoming: 0, past: 0 };
  const seen = new Set<string>();
  store.tx(() => {
    for (const it of items) {
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      const [row] = store.sql.all<Row>('SELECT * FROM event WHERE id = ?', [it.id]);
      if (row && store.isPurged(row)) continue;
      const future = Date.parse(it.start) > now;
      if (it.cancelled) {
        if (row && !row.deleted_at && future) {
          store.upsert('event', store.stamp(row, { deleted_at: nowIso() }));
          sum.removed++;
        }
        continue;
      }
      if (future) sum.upcoming++;
      else sum.past++;
      const prev = readSource(row?.source as string | null);
      const source = JSON.stringify({
        feed: prev?.feed ?? null,
        cal,
        uid: it.uid,
        note: it.note,
      } satisfies EventSource);
      const ended = span ? it.end : null;
      if (!row) {
        store.upsert('event', {
          id: it.id,
          tile_id: tileId,
          occurred_at: it.start,
          tz_offset: it.tz_offset,
          measures: null,
          note: it.note,
          ended_at: ended,
          source,
          created_at: nowIso(),
          updated_at: store.hlc.now(),
          deleted_at: null,
          device_id: store.deviceId,
        });
        sum.added++;
        continue;
      }
      if (row.deleted_at) continue;
      const edited = row.note !== null && row.note !== (prev?.note ?? null);
      const next: Row = { ...row, occurred_at: it.start, tz_offset: it.tz_offset, source };
      if (span) next.ended_at = ended;
      if (!edited) next.note = it.note;
      const sameTime = (a: unknown, b: unknown) =>
        (a == null && b == null) || (a != null && b != null && Date.parse(String(a)) === Date.parse(String(b)));
      const same =
        sameTime(row.occurred_at, next.occurred_at) &&
        sameTime(row.ended_at, next.ended_at) &&
        row.tz_offset === next.tz_offset &&
        row.note === next.note &&
        JSON.stringify(readSource(row.source as string)) === JSON.stringify(readSource(source));
      if (!same) {
        store.upsert('event', store.stamp(next));
        sum.updated++;
      }
    }
  });
  return sum;
}

/** What the store runs for `importFrom('calendar', …)`. */
export const importItems = importCalendar;

import type { ConnectorApp } from '@app/lib/connectors/registry';
import CalendarFile from './CalendarFile.svelte';
import { calendarEventId, readSource } from './ics';

const app: ConnectorApp = {
  sourcePanel: CalendarFile,
  eventSource: {
    read(raw) {
      const cal = readSource(raw);
      return cal ? { key: `cal:${cal.feed ?? cal.cal}`, name: cal.cal, datesLocked: true, perSource: true } : null;
    },
    banner: 'calendar.from',
  },
  eventId: (a) => calendarEventId(a.tile as string, a.uid as string, a.recurrence as string | null),
};
export default app;

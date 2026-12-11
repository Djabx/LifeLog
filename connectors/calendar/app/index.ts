import type { ConnectorApp } from '@app/lib/connectors/registry';
import { calendarEventId } from './ics';

const app: ConnectorApp = {
  eventId: (a) => calendarEventId(a.tracker as string, a.uid as string, a.recurrence as string | null),
};
export default app;

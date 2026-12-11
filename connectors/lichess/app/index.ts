import type { ConnectorApp } from '@app/lib/connectors/registry';
import { lichessEventId } from './io';

const app: ConnectorApp = {
  eventId: (a) => lichessEventId(a.tracker as string, a.kind as 'game' | 'puzzle', a.uid as string),
};
export default app;

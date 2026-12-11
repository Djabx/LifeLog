import type { ConnectorApp } from '@app/lib/connectors/registry';
import { traceEventId } from '@app/lib/io/trace-import';
import StravaImport from './StravaImport.svelte';
import { isStravaExport } from './io';

const app: ConnectorApp = {
  fileImport: {
    claims: (kind, entries) => (kind === 'zip' && entries && isStravaExport(entries) ? 2 : 0),
    Screen: StravaImport,
    needsServer: 'strava.needsServer',
  },
  eventId: (a) => traceEventId(a.tracker as string, `strava:${a.uid}`),
};
export default app;

import type { ConnectorApp } from '@app/lib/connectors/registry';
import HealthImport from './HealthImport.svelte';
import { healthEventId, readHealthSource } from './plan';
import { looksLikeHealth } from './server';

const app: ConnectorApp = {
  eventSource: {
    read: (raw) => (readHealthSource(raw) ? { key: 'health', name: '' } : null),
    banner: 'health.imported',
  },
  fileImport: {
    // The export is an XML file, or a zip holding one. An unreadable zip goes to the server, which says what is wrong.
    claims: (kind, entries) =>
      kind === 'xml' ? 2 : kind === 'zip' && (!entries || looksLikeHealth(entries.map((e) => e.name))) ? 1 : 0,
    Screen: HealthImport,
    needsServer: 'health.needsServer',
  },
  eventId: (a) => healthEventId(a.tile as string, a.uid as string),
};
export default app;

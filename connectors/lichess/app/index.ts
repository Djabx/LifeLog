import type { ConnectorApp } from '@app/lib/connectors/registry';
import { readAccount } from './account';
import { lichessEventId } from './io';
import LichessPanel from './LichessPanel.svelte';

const app: ConnectorApp = {
  soloAccount: {
    Panel: LichessPanel,
    has: () => !!readAccount().username,
    icon: '♟️',
    title: 'lichess.title',
    help: 'accounts.kind.lichess.solo',
  },
  eventId: (a) => lichessEventId(a.tile as string, a.kind as 'game' | 'puzzle', a.uid as string),
};
export default app;

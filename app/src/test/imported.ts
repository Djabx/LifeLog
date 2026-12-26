import type { ChangeSet } from '../lib/types';

/** Adds an event that the server read from a source (Apple Health…), as a sync brings it. */
export function addImported(
  to: { merge: (changes: ChangeSet) => unknown },
  tileId: string,
  source: Record<string, string>,
  at: string,
) {
  to.merge({
    tile: [],
    tile_field: [],
    event: [
      {
        id: `${tileId}-${source.uid}`,
        tile_id: tileId,
        occurred_at: new Date(at).toISOString(),
        tz_offset: 60,
        source: JSON.stringify(source),
        created_at: '2026-12-02T08:00:00.000Z',
        updated_at: '1796000000000-0000-server',
        device_id: 'server',
      },
    ],
  });
}

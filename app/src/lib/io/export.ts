import { db } from '../db/client';
import { download, stamp } from './download';
import { exportBackup } from './backup';

export type ExportKind = 'zip' | 'sqlite' | 'json' | 'csv';

/**
 * Downloads an export. `only` limits it to these trackers (their live entries and files):
 * nothing deleted goes out in a partial export.
 */
export async function exportAs(kind: ExportKind, only?: string[]): Promise<void> {
  const name = `lifelog-${stamp()}`;
  if (kind === 'zip') download(await exportBackup(only), `${name}.lifelog.zip`, 'application/zip');
  else if (kind === 'sqlite')
    download((await db.call('exportSqlite', only)) as BlobPart, `${name}.lifelog.sqlite`, 'application/vnd.sqlite3');
  else if (kind === 'json')
    download(JSON.stringify(await db.call('exportJson', only), null, 2), `${name}.json`, 'application/json');
  else download((await db.call('exportCsv', only)) as string, `${name}.csv`, 'text/csv');
}

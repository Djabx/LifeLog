/// <reference lib="webworker" />
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { SqliteSql } from './sql';
import { createApi, type Api } from './api';
import { DISPLACED } from './displaced';
import { MemoryBlobs, OpfsBlobs } from './blobs';

type Req = { id: number; method: keyof Api; args: unknown[] };

/** Why the database could not be opened on the device. */
export type StorageIssue = 'locked' | 'unsupported' | 'error';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Channel between the LifeLog tabs of this address. Only one tab at a time can open the database
 * on the device (OPFS): the new tab asks to take over (« claim ») and the one holding it
 * hands it over (see `handOver`), instead of leaving the user to hunt for the offending tab.
 */
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('lifelog-db');

/**
 * Opens the database on the device. If another tab holds it, ask it to hand it over and
 * retry for a few seconds (the time it takes to close it, or for the previous tab to finish
 * closing on reload). A sleeping tab may not answer: we then give up.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function openPool(sqlite3: any) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await sqlite3.installOpfsSAHPoolVfs({ name: 'lifelog-pool', forceReinitIfPreviouslyFailed: true });
    } catch (e) {
      if (!isLocked(e) || attempt >= 8) throw e;
      if (attempt === 0) channel?.postMessage('claim');
      await sleep(400);
    }
  }
}

const isLocked = (e: unknown) =>
  e instanceof DOMException && (e.name === 'NoModificationAllowedError' || e.name === 'InvalidStateError');

function issueOf(e: unknown): StorageIssue {
  if (isLocked(e)) return 'locked';
  if (!self.isSecureContext || !navigator.storage?.getDirectory || String(e).includes('Missing required OPFS'))
    return 'unsupported';
  return 'error';
}

/** True once this tab has handed the database to another: it can no longer read or write anything. */
let displaced = false;

const ready = (async () => {
  const sqlite3 = await sqlite3InitModule();
  try {
    const pool = await openPool(sqlite3);
    const db = new pool.OpfsSAHPoolDb('/lifelog.sqlite3');
    if (channel) channel.onmessage = (m) => m.data === 'claim' && handOver(db, pool);
    return createApi(
      sqlite3,
      new SqliteSql(sqlite3, db),
      true,
      null,
      await OpfsBlobs.open().catch(() => new MemoryBlobs()),
    );
  } catch (e) {
    console.warn('[LifeLog] OPFS indisponible, base en mémoire uniquement.', e);
    return createApi(sqlite3, SqliteSql.memory(sqlite3), false, { issue: issueOf(e), detail: String(e) });
  }
})();

/** Another tab has just opened LifeLog: we close the database to leave it to that tab. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function handOver(db: any, pool: any) {
  if (displaced) return;
  displaced = true;
  try {
    db.close();
    pool.pauseVfs();
  } catch (e) {
    console.warn('[LifeLog] Fermeture de la base incomplète.', e);
  }
  self.postMessage({ event: 'displaced' });
}

self.onmessage = async (msg: MessageEvent<Req>) => {
  const { id, method, args } = msg.data;
  try {
    const api = await ready;
    if (displaced) throw new Error(DISPLACED);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await (api[method] as any)(...args);
    self.postMessage({ id, result });
  } catch (e) {
    self.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
};

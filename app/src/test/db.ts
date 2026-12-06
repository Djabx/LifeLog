/**
 * In-process stand-in for the database worker.
 *
 * `lib/db/client.ts` talks to `worker.ts` through `postMessage`. Tests have no OPFS and no real
 * workers, so `setup.ts` replaces the global `Worker` with `FakeWorker`, which answers the same
 * messages from `createApi` over an in-memory SQLite database. The real `DbClient` is used
 * unchanged, and every message goes through `structuredClone` as it would between threads.
 */
import { createApi, type Api, type StorageProblem } from '../lib/db/api';
import { memorySql, sqlite3 } from './sqlite';

type Req = { id: number; method: keyof Api; args: unknown[] };

let api: Api | null = null;
let storage: { persistent: boolean; problem: StorageProblem | null } = { persistent: true, problem: null };

/** The API behind the fake worker: lets a test arrange data without going through the client. */
export async function rawApi(): Promise<Api> {
  api ??= createApi(await sqlite3(), await memorySql(), storage.persistent, storage.problem);
  return api;
}

/** Starts again from an empty database, kept on the device unless told otherwise. */
export async function resetDb(opts: Partial<typeof storage> = {}): Promise<Api> {
  storage = { persistent: true, problem: null, ...opts };
  api = null;
  return rawApi();
}

export class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((msg: MessageEvent) => void) | null = null;
  terminated = false;

  constructor(_url: string | URL, _opts?: WorkerOptions) {
    FakeWorker.instances.push(this);
  }

  postMessage(data: Req) {
    const { id, method, args } = structuredClone(data);
    void rawApi().then(async (a) => {
      let reply: { id: number; result?: unknown; error?: string };
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        reply = { id, result: await (a[method] as any)(...args) };
      } catch (e) {
        reply = { id, error: e instanceof Error ? e.message : String(e) };
      }
      this.emit(reply);
    });
  }

  /** Sends a message to the page, as the worker would. */
  emit(data: unknown) {
    this.onmessage?.({ data: structuredClone(data) } as MessageEvent);
  }

  terminate() {
    this.terminated = true;
  }

  addEventListener() {}
  removeEventListener() {}
}

/** Every non-deleted event in the database, as the old in-memory list had them. */
export async function events() {
  return (await rawApi()).listAllEvents();
}

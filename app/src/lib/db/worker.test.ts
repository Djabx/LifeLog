import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sqlite3 } from '../../test/sqlite';
import { DISPLACED } from './displaced';

/** What installOpfsSAHPoolVfs does on the next calls: open, or throw. */
let opens: (() => unknown)[];
const paused = vi.fn();

vi.mock('@sqlite.org/sqlite-wasm', async () => {
  const { sqlite3 } = await import('../../test/sqlite');
  const real = await sqlite3();
  return {
    default: async () =>
      Object.assign(Object.create(real), {
        installOpfsSAHPoolVfs: async () => {
          const next = opens.shift();
          if (next) next();
          return {
            OpfsSAHPoolDb: class extends real.oo1.DB {
              constructor() {
                super(':memory:');
              }
            },
            pauseVfs: paused,
          };
        },
      }),
  };
});

type Reply = { id?: number; result?: unknown; error?: string; event?: string };

/** The worker's global scope: messages in, replies out. */
function scope(secure = true) {
  const replies: Reply[] = [];
  const self = {
    isSecureContext: secure,
    postMessage: (m: Reply) => replies.push(m),
    onmessage: null as null | ((m: MessageEvent) => Promise<void>),
  };
  vi.stubGlobal('self', self);
  let id = 0;
  const call = async (method: string, ...args: unknown[]) => {
    const n = ++id;
    await self.onmessage!({ data: { id: n, method, args } } as MessageEvent);
    return replies.find((r) => r.id === n)!;
  };
  return { replies, call };
}

async function start(secure = true) {
  vi.resetModules();
  const s = scope(secure);
  await import('./worker');
  return s;
}

const locked = () => {
  throw new DOMException('locked', 'NoModificationAllowedError');
};

beforeEach(async () => {
  await sqlite3();
  opens = [];
  paused.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('database worker', () => {
  it('opens the database on the device and answers calls', async () => {
    const { call } = await start();
    expect((await call('info')).result).toMatchObject({ persistent: true, problem: null });
    expect((await call('listTrackers')).result).toEqual([]);
  });

  it('sends back the error of a failed call', async () => {
    const { call } = await start();
    expect((await call('nope')).error).toMatch(/not a function/);
  });

  it('asks another tab for the database, and waits for it', async () => {
    opens = [locked, locked];
    const other = new BroadcastChannel('lifelog-db');
    const claims: unknown[] = [];
    other.onmessage = (m) => claims.push(m.data);
    const { call } = await start();
    expect((await call('info')).result).toMatchObject({ persistent: true });
    await vi.waitFor(() => expect(claims).toEqual(['claim']));
    other.close();
  });

  it('falls back on memory when the database stays locked', async () => {
    opens = Array(9).fill(locked);
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const { call } = await start();
    const info = call('info');
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();
    expect((await info).result).toMatchObject({ persistent: false, problem: { issue: 'locked' } });
  });

  it('tells why the device cannot keep the database', async () => {
    opens = [
      () => {
        throw new Error('Missing required OPFS APIs');
      },
    ];
    let s = await start();
    expect((await s.call('info')).result).toMatchObject({ persistent: false, problem: { issue: 'unsupported' } });

    vi.stubGlobal('navigator', { storage: { getDirectory: () => {} } });
    opens = [
      () => {
        throw new Error('disk I/O');
      },
    ];
    s = await start();
    expect((await s.call('info')).result).toMatchObject({
      persistent: false,
      problem: { issue: 'error', detail: 'Error: disk I/O' },
    });
  });

  it('hands the database over to a new tab', async () => {
    const { call, replies } = await start();
    await call('info');
    const other = new BroadcastChannel('lifelog-db');
    other.postMessage('claim');
    await vi.waitFor(() => expect(replies).toContainEqual({ event: 'displaced' }));
    expect(paused).toHaveBeenCalledTimes(1);
    expect((await call('listTrackers')).error).toBe(DISPLACED);
    // A second claim changes nothing.
    other.postMessage('claim');
    await new Promise((r) => setTimeout(r, 20));
    expect(replies.filter((r) => r.event)).toHaveLength(1);
    other.close();
  });
});

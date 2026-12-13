import { afterEach, describe, expect, it, vi } from 'vitest';
import { MANIFESTS } from '@app/lib/connectors/manifest';
import { buildMapping, defaultChoices, iconOfType, isStravaExport, run, status, upload } from './io';

const slot = (_: string, f: string) => f;

describe('Strava export', () => {
  it('is recognised by its csv and its folder', () => {
    expect(isStravaExport([{ name: 'activities.csv' }, { name: 'activities/1.gpx' }])).toBe(true);
    expect(isStravaExport([{ name: 'activities.csv' }])).toBe(false);
    expect(isStravaExport([{ name: 'lifelog.sqlite' }])).toBe(false);
  });

  it('proposes the tile of the same name, else a new one', () => {
    const c = defaultChoices(
      ['Run', 'Ride'],
      [
        { id: 't1', name: ' run ', archived_at: null },
        { id: 't2', name: 'Ride', archived_at: '2026-01-01' },
      ],
    );
    expect(c.Run).toEqual({ kind: 'tile', id: 't1' });
    expect(c.Ride).toEqual({ kind: 'new', name: 'Ride' });
  });

  it('builds the body of the run', () => {
    const fields = [
      { id: 'f1', tile_id: 't1', name: 'Distance', unit: 'm' },
      { id: 'f2', tile_id: 't2', name: 'Distance', unit: 'km' },
    ];
    const m = buildMapping(
      {
        Run: { kind: 'tile', id: 't1' },
        Ride: { kind: 'new', name: ' ' },
        Yoga: { kind: 'skip' },
      },
      fields,
      (id) => id === 't1',
      slot,
      'Strava',
    );
    expect(Object.keys(m).sort()).toEqual(['Ride', 'Run']);
    expect(m.Run.tile_id).toBe('t1');
    expect(m.Run.span).toBe(true);
    expect(m.Run.fields?.distance).toEqual({ id: 'f1', factor: 1000 });
    expect(m.Ride.create).toEqual({
      name: 'Ride',
      icon: '🚴',
      group: 'Strava',
      fields: ['Distance', 'Duration', 'Elevation gain'],
    });
  });
});

describe('icons by activity type', () => {
  it("picks the icon of the type, in English or French, else Strava's own", () => {
    expect(iconOfType('Run')).toBe('🏃');
    expect(iconOfType('Course à pied')).toBe('🏃');
    expect(iconOfType('  sortie a velo ')).toBe('🚴');
    expect(iconOfType('Natation')).toBe('🏊');
    expect(iconOfType('Underwater Basket Weaving')).toBe(MANIFESTS.strava.icon);
  });
  it('gives each new tile the icon of its type', () => {
    const m = buildMapping(
      {
        Swim: { kind: 'new', name: 'Swim' },
        Odd: { kind: 'new', name: 'Odd' },
      },
      [],
      () => false,
      slot,
    );
    expect(m.Swim.create?.icon).toBe('🏊');
    expect(m.Odd.create?.icon).toBe('🟧');
  });
});

describe('server calls', () => {
  afterEach(() => vi.unstubAllGlobals());

  class FakeXhr {
    static last: FakeXhr;
    status = 201;
    statusText = 'x';
    responseText = '{"id":"j","summary":{}}';
    upload: { onprogress?: (e: unknown) => void } = {};
    onload?: () => void;
    onerror?: () => void;
    onabort?: () => void;
    withCredentials = false;
    constructor() {
      FakeXhr.last = this;
    }
    open() {}
    abort() {
      this.onabort?.();
    }
    send() {}
  }

  it('sends the zip and tells the progress', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    const seen: number[] = [];
    const p = upload(new Blob(['x']), (f) => seen.push(f));
    FakeXhr.last.upload.onprogress?.({
      lengthComputable: true,
      loaded: 1,
      total: 4,
    });
    FakeXhr.last.onload?.();
    expect((await p).id).toBe('j');
    expect(seen).toEqual([0.25]);
  });

  it('reports the server error, a lost network and an abort', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    const a = upload(new Blob(['x']), () => {});
    Object.assign(FakeXhr.last, {
      status: 400,
      responseText: '{"error":"not a Strava export"}',
    });
    FakeXhr.last.onload?.();
    await expect(a).rejects.toThrow('not a Strava export');
    const b = upload(new Blob(['x']), () => {});
    FakeXhr.last.onerror?.();
    await expect(b).rejects.toThrow();
    const ctl = new AbortController();
    const c = upload(new Blob(['x']), () => {}, ctl.signal);
    ctl.abort();
    await expect(c).rejects.toThrow('aborted');
  });

  it('starts a run and reads its progress', async () => {
    const f = vi.fn(
      async (_url: string, init?: RequestInit) =>
        new Response(init?.method === 'POST' ? null : '{"state":"done"}', {
          status: init?.method === 'POST' ? 202 : 200,
        }),
    );
    vi.stubGlobal('fetch', f);
    await run('j', {}, false);
    expect(JSON.parse(f.mock.calls[0][1]!.body as string)).toEqual({
      mapping: {},
      keep_files: false,
    });
    expect((await status('j')).state).toBe('done');
    vi.stubGlobal('fetch', async () => new Response('{"error":"already started"}', { status: 409 }));
    await expect(run('j', {}, true)).rejects.toThrow('already started');
  });
});

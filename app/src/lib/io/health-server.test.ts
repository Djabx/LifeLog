import { afterEach, describe, expect, it, vi } from 'vitest';
import { looksLikeHealth, run, status, upload } from './health-server';

afterEach(() => vi.unstubAllGlobals());

describe('Apple Health through the server', () => {
  it('recognises an export by its xml', () => {
    expect(looksLikeHealth(['apple_health_export/export.xml', 'apple_health_export/export_cda.xml'])).toBe(true);
    expect(looksLikeHealth(['export.XML'])).toBe(true);
    expect(looksLikeHealth(['notes.txt', 'myexport.xml'])).toBe(false);
  });

  it('sends the file to the health endpoint', async () => {
    const urls: string[] = [];
    class Xhr {
      status = 201;
      statusText = '';
      responseText = '{"id":"j","scan":{"total":1,"sources":[],"types":[]}}';
      upload = {};
      onload?: () => void;
      open(_m: string, url: string) {
        urls.push(url);
      }
      send() {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('XMLHttpRequest', Xhr);
    expect((await upload(new Blob(['x']), () => {})).id).toBe('j');
    expect(urls).toEqual(['/api/v1/import/health']);
  });

  it('starts the run and reads the progress', async () => {
    const f = vi.fn(async (_u: string, init?: RequestInit) =>
      init?.method === 'POST' ? new Response(null, { status: 202 }) : new Response('{"state":"done"}'),
    );
    vi.stubGlobal('fetch', f);
    await run('j', { mapping: {}, filter: { sources: [] } });
    expect(f.mock.calls[0][0]).toBe('/api/v1/import/health/j/run');
    expect((await status('j')).state).toBe('done');
  });

  it('reports the server error, JSON or not', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"already running"}', { status: 409 })),
    );
    await expect(run('j', { mapping: {}, filter: { sources: [] } })).rejects.toThrow('already running');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('oops', { status: 500, statusText: 'Server Error' })),
    );
    await expect(status('j')).rejects.toThrow('Server Error');
  });
});

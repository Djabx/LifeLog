import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachError, fmtBytes, makeThumb, readFile } from './attach';

afterEach(() => vi.unstubAllGlobals());

describe('fmtBytes', () => {
  it('uses human units', () => {
    expect(fmtBytes(12)).toBe('12 B');
    expect(fmtBytes(2048)).toBe('2 KB');
    expect(fmtBytes(5 * 1024 ** 2)).toBe('5 MB');
    expect(fmtBytes(1.5 * 1024 ** 3)).toBe('1.5 GB');
  });
});

describe('attachError', () => {
  it('turns the worker codes into sentences and leaves other errors alone', () => {
    expect(attachError(new Error('attachment:tooBig'))).toMatch(/too big/);
    expect(attachError(new Error('attachment:full'))).toMatch(/Not enough room/);
    expect(attachError(new Error('attachment:noEvent'))).toMatch(/no longer exists/);
    expect(attachError(new Error('boom'))).toBe('boom');
    expect(attachError('plain')).toBe('plain');
  });
});

describe('makeThumb', () => {
  const photo = new File(['x'], 'p.jpg', { type: 'image/jpeg' });

  it('skips what is not an image, or when the browser cannot decode', async () => {
    expect(await makeThumb(new File(['x'], 'a.gpx', { type: '' }))).toBeNull();
    vi.stubGlobal('createImageBitmap', undefined);
    expect(await makeThumb(photo)).toBeNull();
  });

  it('draws a small JPEG', async () => {
    const close = vi.fn();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 800, height: 400, close })),
    );
    const draw = vi.fn();
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: draw }),
      toDataURL: () => 'data:image/jpeg;base64,AAAA',
    };
    const real = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
      tag === 'canvas' ? (canvas as unknown as HTMLElement) : real(tag),
    );
    expect(await makeThumb(photo)).toBe('data:image/jpeg;base64,AAAA');
    expect(canvas.width).toBe(160);
    expect(canvas.height).toBe(80);
    expect(close).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('gives up quietly when decoding fails or the canvas returns something else', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        throw new Error('bad image');
      }),
    );
    expect(await makeThumb(photo)).toBeNull();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 10, height: 10, close: () => {} })),
    );
    const canvas = { getContext: () => null, toDataURL: () => 'data:,' };
    const real = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
      tag === 'canvas' ? (canvas as unknown as HTMLElement) : real(tag),
    );
    expect(await makeThumb(photo)).toBeNull();
    vi.restoreAllMocks();
  });
});

describe('readFile', () => {
  it('reads the bytes of a file', async () => {
    const f = await readFile(new File(['abc'], 'a.txt', { type: 'text/plain' }));
    expect(f).toMatchObject({ name: 'a.txt', mime: 'text/plain', thumb: null });
    expect([...f.bytes]).toEqual([97, 98, 99]);
  });
});

import { describe, expect, it } from 'vitest';
import { gunzip, isFit, isGzip, readFit } from './fit';
import { parseTrack, traceFormat } from './track';
import { readTraceFile } from './trace-import';
import { Fit, s32, sample, semi, T0 } from '../../test/fit';

describe('fit', () => {
  it('recognises a FIT file by its header', () => {
    expect(isFit(sample())).toBe(true);
    expect(isFit(new TextEncoder().encode('<gpx/>'))).toBe(false);
    expect(traceFormat(sample())).toBe('fit');
  });

  it('reads position, altitude and time of the records', () => {
    const p = readFit(sample());
    expect(p).toHaveLength(3);
    expect(p[0].lat).toBeCloseTo(48, 5);
    expect(p[1].lat).toBeCloseTo(48.01, 5);
    expect(p[0].ele).toBeCloseTo(100, 1);
    expect(p[2].ele).toBeCloseTo(90, 1);
    expect(p[0].time).toBe(Date.parse('2026-12-01T08:00:00Z'));
    expect(p[2].time).toBe(Date.parse('2026-12-01T08:02:00Z'));
  });

  it('reads a big-endian file too', () => {
    expect(readFit(sample(false))[1].lat).toBeCloseTo(48.01, 5);
  });

  it('skips records without a position and other kinds of messages', () => {
    const f = new Fit();
    f.define(1, 21, [[253, 4, 0x86]]).data(1, ...f.u32le(T0)); // an event message
    f.define(0, 20, [
      [253, 4, 0x86],
      [0, 4, 0x85],
      [1, 4, 0x85],
    ]);
    f.data(0, ...f.u32le(T0), ...s32(0x7fffffff), ...s32(0x7fffffff)); // invalid position
    f.data(0, ...f.u32le(T0 + 1), ...s32(semi(1)), ...s32(semi(2)));
    const p = readFit(f.build());
    expect(p).toHaveLength(1);
    expect(p[0].ele).toBeNull();
  });

  it('follows compressed timestamps', () => {
    const f = new Fit();
    f.define(0, 20, [
      [253, 4, 0x86],
      [0, 4, 0x85],
      [1, 4, 0x85],
    ]);
    f.data(0, ...f.u32le(T0), ...s32(semi(1)), ...s32(semi(2)));
    f.define(1, 20, [
      [0, 4, 0x85],
      [1, 4, 0x85],
    ]);
    // Compressed header: bit 7, local type 1 (bits 5-6), 5-bit offset. T0 is a multiple of 32? Use its low bits.
    const low = T0 & 0x1f;
    f.raw(0x80 | (1 << 5) | ((low + 3) & 0x1f), ...s32(semi(1.1)), ...s32(semi(2)));
    const p = readFit(f.build());
    expect(p).toHaveLength(2);
    expect((p[1].time! - p[0].time!) / 1000).toBe(3);
  });

  it('skips developer fields', () => {
    const f = new Fit();
    f.define(
      0,
      20,
      [
        [0, 4, 0x85],
        [1, 4, 0x85],
      ],
      { dev: [[3, 0]] },
    );
    f.data(0, ...s32(semi(1)), ...s32(semi(2)), 9, 9, 9);
    f.data(0, ...s32(semi(1.5)), ...s32(semi(2)), 9, 9, 9);
    expect(readFit(f.build())).toHaveLength(2);
  });

  it('refuses a file that does not add up', () => {
    expect(() => readFit(new Uint8Array([1, 2, 3]))).toThrow('fit:corrupted');
    const f = new Fit();
    f.data(3, 1, 2, 3); // data message with no definition
    expect(() => readFit(f.build())).toThrow('fit:corrupted');
    // A file cut inside a message is refused when nothing was read before the cut, and keeps what it has otherwise.
    expect(() => readFit(sample().slice(0, 40))).toThrow('fit:corrupted');
    expect(readFit(sample().slice(0, 14 + 17 + 15 + 6))).toHaveLength(1);
    expect(() => readFit(new Uint8Array([4, 0x20, 0, 0, 0, 0, 0, 0, 0x2e, 0x46, 0x49, 0x54]))).toThrow('fit:corrupted');
  });

  it('is read by parseTrack, and a track with no point is empty', () => {
    expect(parseTrack(sample()).points).toHaveLength(3);
    const f = new Fit();
    f.define(0, 20, [[253, 4, 0x86]]).data(0, ...f.u32le(T0));
    expect(() => parseTrack(f.build())).toThrow('track:empty');
    expect(() =>
      parseTrack(new Uint8Array([14, 0x20, 0, 0, 255, 255, 255, 127, 0x2e, 0x46, 0x49, 0x54, 0, 0, 9, 9, 9])),
    ).toThrow();
  });

  it('gives up on a gzip file that inflates past the limit', async () => {
    const big = new Uint8Array(200_000);
    const gz = new Uint8Array(
      await new Response(new Blob([big]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(),
    );
    expect(gz.byteLength).toBeLessThan(2000);
    await expect(gunzip(gz, 100_000)).rejects.toThrow('gzip:tooBig');
    expect((await gunzip(gz, 300_000)).byteLength).toBe(200_000);
    await expect(readTraceFile('bomb.gz', gz, 0)).rejects.toThrow();
  });

  it('inflates a gzip file and reads the trace inside', async () => {
    const raw = sample();
    const gz = new Uint8Array(
      await new Response(
        new Blob([raw as unknown as BlobPart]).stream().pipeThrough(new CompressionStream('gzip')),
      ).arrayBuffer(),
    );
    expect(isGzip(gz)).toBe(true);
    expect(isGzip(raw)).toBe(false);
    expect([...(await gunzip(gz))]).toEqual([...raw]);
    const info = await readTraceFile('a.fit.gz', gz, 0);
    expect(info).toMatchObject({ name: 'a.fit', trace: 'fit' });
    expect(info.gz).toBe(true);
    expect(info.start).toBe(Date.parse('2026-12-01T08:00:00Z'));
    await expect(readTraceFile('x.gz', new Uint8Array([0x1f, 0x8b, 1, 2, 3]), 0)).rejects.toThrow('track:unsupported');
  });
});

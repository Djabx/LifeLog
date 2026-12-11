/** A tiny FIT writer for tests: header, definition and data messages. */
export class Fit {
  private body: number[] = [];
  private u32 = (n: number, little = true) =>
    little
      ? [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]
      : [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  private u16 = (n: number, little = true) => (little ? [n & 255, (n >> 8) & 255] : [(n >> 8) & 255, n & 255]);

  define(
    local: number,
    global: number,
    fields: [number, number, number][],
    opts: { little?: boolean; dev?: [number, number][] } = {},
  ) {
    const little = opts.little ?? true;
    this.body.push(0x40 | (opts.dev ? 0x20 : 0) | local, 0, little ? 0 : 1, ...this.u16(global, little), fields.length);
    for (const [n, s, t] of fields) this.body.push(n, s, t);
    if (opts.dev) {
      this.body.push(opts.dev.length);
      for (const [size, idx] of opts.dev) this.body.push(0, size, idx);
    }
    return this;
  }
  raw(...b: number[]) {
    this.body.push(...b);
    return this;
  }
  /** A data message: the values are already encoded. */
  data(local: number, ...bytes: number[]) {
    this.body.push(local, ...bytes);
    return this;
  }
  build(): Uint8Array {
    const header = [14, 0x20, 0, 0, ...this.u32(this.body.length), 0x2e, 0x46, 0x49, 0x54, 0, 0];
    return new Uint8Array([...header, ...this.body, 0, 0]);
  }
  u32le = this.u32;
  u16le = this.u16;
}

export const semi = (deg: number) => Math.round((deg * 2 ** 31) / 180);
export const s32 = (n: number, little = true) => {
  const v = new DataView(new ArrayBuffer(4));
  v.setInt32(0, n, little);
  return [...new Uint8Array(v.buffer)];
};
// 2026-12-01T08:00:00Z in FIT seconds.
export const T0 = Date.parse('2026-12-01T08:00:00Z') / 1000 - 631065600;

export function sample(little = true) {
  const f = new Fit();
  // record: timestamp(253,u32), lat(0,s32), lon(1,s32), altitude(2,u16)
  f.define(
    0,
    20,
    [
      [253, 4, 0x86],
      [0, 4, 0x85],
      [1, 4, 0x85],
      [2, 2, 0x84],
    ],
    { little },
  );
  const rec = (t: number, lat: number, lon: number, altM: number) =>
    f.data(
      0,
      ...f.u32le(t, little),
      ...s32(semi(lat), little),
      ...s32(semi(lon), little),
      ...f.u16le(Math.round((altM + 500) * 5), little),
    );
  rec(T0, 48.0, 2.0, 100);
  rec(T0 + 60, 48.01, 2.0, 130);
  rec(T0 + 120, 48.02, 2.0, 90);
  return f.build();
}

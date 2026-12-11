/**
 * Minimal reader for Garmin FIT activity files: the position, altitude and time of every
 * `record` message, which is all the trace viewer and the import need. Developer fields are
 * skipped, CRCs are not checked, and nothing is read beyond what the header says.
 */

/** Seconds between the Unix epoch and the FIT epoch (1989-12-31 00:00:00 UTC). */
const FIT_EPOCH = 631065600;

export interface FitPoint {
  lat: number;
  lon: number;
  ele: number | null;
  /** Epoch milliseconds. */
  time: number | null;
}

interface Field {
  num: number;
  size: number;
}
interface Definition {
  little: boolean;
  global: number;
  fields: Field[];
  /** Bytes taken by the developer fields of a data message. */
  dev: number;
}

/** True when the bytes start like a FIT file (`.FIT` at offset 8). */
export function isFit(b: Uint8Array): boolean {
  return b.length >= 12 && b[8] === 0x2e && b[9] === 0x46 && b[10] === 0x49 && b[11] === 0x54;
}

const SEMI = 180 / 2 ** 31;

function uint(view: DataView, at: number, size: number, little: boolean): number | null {
  switch (size) {
    case 1: {
      const v = view.getUint8(at);
      return v === 0xff ? null : v;
    }
    case 2: {
      const v = view.getUint16(at, little);
      return v === 0xffff ? null : v;
    }
    case 4: {
      const v = view.getUint32(at, little);
      return v === 0xffffffff ? null : v;
    }
    default:
      return null;
  }
}

/** Reads the `record` messages. Throws `fit:corrupted` when the structure does not add up. */
export function readFit(bytes: Uint8Array): FitPoint[] {
  if (!isFit(bytes)) throw new Error('fit:corrupted');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerSize = bytes[0];
  if (headerSize < 12) throw new Error('fit:corrupted');
  const end = Math.min(bytes.length, headerSize + view.getUint32(4, true));
  const defs: (Definition | undefined)[] = [];
  const points: FitPoint[] = [];
  let p = headerSize;
  let clock = 0; // last full timestamp, in FIT seconds
  try {
    while (p < end) {
      const h = bytes[p++];
      let local: number;
      let compressed: number | null = null;
      if (h & 0x80) {
        local = (h >> 5) & 0x03;
        compressed = h & 0x1f;
      } else if (h & 0x40) {
        // Definition message.
        local = h & 0x0f;
        const little = bytes[p + 1] === 0;
        const global = view.getUint16(p + 2, little);
        const n = bytes[p + 4];
        p += 5;
        const fields: Field[] = [];
        for (let i = 0; i < n; i++) {
          fields.push({ num: bytes[p], size: bytes[p + 1] });
          p += 3;
        }
        let dev = 0;
        if (h & 0x20) {
          const m = bytes[p++];
          for (let i = 0; i < m; i++) {
            dev += bytes[p + 1];
            p += 3;
          }
        }
        defs[local] = { little, global, fields, dev };
        continue;
      } else {
        local = h & 0x0f;
      }
      const def = defs[local];
      if (!def) throw new Error('fit:corrupted');
      let lat: number | null = null;
      let lon: number | null = null;
      let alt: number | null = null;
      let ts: number | null = null;
      for (const f of def.fields) {
        if (def.global === 20) {
          if ((f.num === 0 || f.num === 1) && f.size === 4) {
            const v = view.getInt32(p, def.little);
            if (v !== 0x7fffffff) {
              if (f.num === 0) lat = v * SEMI;
              else lon = v * SEMI;
            }
          } else if (f.num === 2 && f.size === 2) {
            const v = uint(view, p, 2, def.little);
            if (v != null && alt == null) alt = v / 5 - 500;
          } else if (f.num === 78 && f.size === 4) {
            const v = uint(view, p, 4, def.little);
            if (v != null) alt = v / 5 - 500;
          }
        }
        if (f.num === 253 && f.size === 4) ts = uint(view, p, 4, def.little);
        p += f.size;
      }
      p += def.dev;
      if (compressed != null) {
        // The 5 low bits of the time, relative to the last full timestamp.
        let t = (clock & ~0x1f) + compressed;
        if (compressed < (clock & 0x1f)) t += 0x20;
        ts = t;
      }
      if (ts != null) clock = ts;
      if (def.global === 20 && lat != null && lon != null) {
        points.push({ lat, lon, ele: alt, time: ts != null ? (ts + FIT_EPOCH) * 1000 : null });
      }
    }
  } catch (e) {
    // A file cut short keeps what was read before the cut; one that is cut before any position is refused.
    if (e instanceof RangeError && points.length) return points;
    if (e instanceof RangeError) throw new Error('fit:corrupted');
    throw e;
  }
  return points;
}

/** Inflates a gzip stream (a Strava `.fit.gz`), giving up when the result passes `limit` bytes (a gzip bomb). */
export async function gunzip(bytes: Uint8Array, limit = 25 * 1024 * 1024): Promise<Uint8Array> {
  const stream = new Blob([bytes as unknown as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new Error('gzip:tooBig');
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

export const isGzip = (b: Uint8Array) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;

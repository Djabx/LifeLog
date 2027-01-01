/**
 * Minimal zip reader for a `File`/`Blob`: lists the entries from the central directory and
 * streams one of them, inflated on the fly. Nothing is loaded whole in memory, so a
 * big archive stays readable on a phone. Zip64 is not supported.
 */

export interface ZipEntry {
  name: string;
  /** 0 = stored, 8 = deflate. */
  method: number;
  compressedSize: number;
  size: number;
  /** Offset of the local header. */
  offset: number;
}

async function bytes(blob: Blob, from: number, to: number): Promise<DataView> {
  const buf = await blob.slice(from, to).arrayBuffer();
  return new DataView(buf);
}

export async function readZipEntries(blob: Blob): Promise<ZipEntry[]> {
  const tail = Math.min(blob.size, 22 + 65535);
  const end = await bytes(blob, blob.size - tail, blob.size);
  let eocd = -1;
  for (let i = tail - 22; i >= 0; i--) {
    if (end.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a zip file');
  const count = end.getUint16(eocd + 10, true);
  const dirSize = end.getUint32(eocd + 12, true);
  const dirOffset = end.getUint32(eocd + 16, true);
  if (count === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff) throw new Error('Zip64 is not supported');
  const dir = await bytes(blob, dirOffset, dirOffset + dirSize);
  const raw = new Uint8Array(dir.buffer);
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > dir.byteLength || dir.getUint32(p, true) !== 0x02014b50) throw new Error('Corrupted zip file');
    const nameLen = dir.getUint16(p + 28, true);
    const extraLen = dir.getUint16(p + 30, true);
    const commentLen = dir.getUint16(p + 32, true);
    entries.push({
      name: new TextDecoder().decode(raw.slice(p + 46, p + 46 + nameLen)),
      method: dir.getUint16(p + 10, true),
      compressedSize: dir.getUint32(p + 20, true),
      size: dir.getUint32(p + 24, true),
      offset: dir.getUint32(p + 42, true),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** The content of one entry as a stream of bytes. */
export async function zipEntryStream(blob: Blob, e: ZipEntry): Promise<ReadableStream<Uint8Array>> {
  const head = await bytes(blob, e.offset, e.offset + 30);
  if (head.getUint32(0, true) !== 0x04034b50) throw new Error('Corrupted zip file');
  const start = e.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const data = blob.slice(start, start + e.compressedSize).stream() as ReadableStream<Uint8Array>;
  if (e.method === 0) return data;
  if (e.method === 8)
    return data.pipeThrough(
      new DecompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
    );
  throw new Error(`Unsupported zip compression (${e.method})`);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Writes a zip (no compression: photos and traces are compressed already, and the database
 * is not worth a codec) as a `Blob`, so the browser may keep the parts out of memory. Zip64
 * is not supported: the whole archive stays under 4 GB.
 */
export class ZipWriter {
  private parts: BlobPart[] = [];
  private dir: Uint8Array[] = [];
  private offset = 0;

  add(name: string, data: Uint8Array): void {
    const nameBytes = new TextEncoder().encode(name);
    const crc = crc32(data);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(4, 20, true);
    head.setUint16(6, 0x0800, true); // UTF-8 names
    head.setUint32(14, crc, true);
    head.setUint32(18, data.length, true);
    head.setUint32(22, data.length, true);
    head.setUint16(26, nameBytes.length, true);
    // A copy the browser keeps, and may move to the disk: the bytes themselves are let go at once.
    this.parts.push(new Blob([head.buffer, nameBytes as BlobPart, data as BlobPart]));
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, data.length, true);
    c.setUint16(28, nameBytes.length, true);
    c.setUint32(42, this.offset, true);
    const entry = new Uint8Array(46 + nameBytes.length);
    entry.set(new Uint8Array(c.buffer));
    entry.set(nameBytes, 46);
    this.dir.push(entry);
    this.offset += 30 + nameBytes.length + data.length;
    if (this.offset > 0xfffffff0) throw new Error('Zip too big');
  }

  finish(): Blob {
    const size = this.dir.reduce((n, e) => n + e.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.dir.length, true);
    end.setUint16(10, this.dir.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, this.offset, true);
    return new Blob([...this.parts, ...(this.dir as BlobPart[]), end.buffer], { type: 'application/zip' });
  }
}

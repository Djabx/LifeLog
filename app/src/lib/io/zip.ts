/**
 * Minimal zip reader for a `File`/`Blob`: lists the entries from the central directory and
 * streams one of them, inflated on the fly. Nothing is loaded whole in memory, so a
 * multi-gigabyte Apple Health export stays readable on a phone. Zip64 is not supported.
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
  if (e.method === 8) return data.pipeThrough(new DecompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  throw new Error(`Unsupported zip compression (${e.method})`);
}

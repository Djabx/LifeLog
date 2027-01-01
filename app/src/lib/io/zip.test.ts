import { describe, expect, it } from 'vitest';
import { crc32, readZipEntries, zipEntryStream, ZipWriter } from './zip';
import { makeZip } from '../../test/zip';

const text = (s: ReadableStream<Uint8Array>) => new Response(s).text();

describe('zip', () => {
  const files = { 'a/one.txt': 'hello '.repeat(500), 'b.txt': 'é accentué', empty: '' };

  it('lists and reads deflated entries', async () => {
    const zip = await makeZip(files);
    const entries = await readZipEntries(zip);
    expect(entries.map((e) => e.name)).toEqual(['a/one.txt', 'b.txt', 'empty']);
    expect(entries[0].size).toBe(3000);
    expect(entries[0].compressedSize).toBeLessThan(3000);
    for (const e of entries) expect(await text(await zipEntryStream(zip, e))).toBe(files[e.name as keyof typeof files]);
  });

  it('reads stored entries', async () => {
    const zip = await makeZip(files, true);
    const entries = await readZipEntries(zip);
    expect(entries.every((e) => e.method === 0)).toBe(true);
    expect(await text(await zipEntryStream(zip, entries[1]))).toBe('é accentué');
  });

  it('refuses what is not a zip, a damaged directory and unknown compression', async () => {
    await expect(readZipEntries(new Blob(['nope']))).rejects.toThrow('Not a zip');
    const zip = await makeZip(files, true);
    const bytes = new Uint8Array(await zip.arrayBuffer());
    const [first] = await readZipEntries(zip);
    // Break the signature of the first central directory record.
    const eocd = bytes.length - 22;
    const dirOffset = new DataView(bytes.buffer).getUint32(eocd + 16, true);
    const broken = bytes.slice();
    broken[dirOffset] = 0;
    await expect(readZipEntries(new Blob([broken]))).rejects.toThrow('Corrupted');
    await expect(zipEntryStream(zip, { ...first, method: 99 })).rejects.toThrow('Unsupported');
    await expect(zipEntryStream(zip, { ...first, offset: 5 })).rejects.toThrow('Corrupted');
  });

  it('refuses zip64', async () => {
    const zip = await makeZip(files, true);
    const bytes = new Uint8Array(await zip.arrayBuffer());
    new DataView(bytes.buffer).setUint32(bytes.length - 22 + 16, 0xffffffff, true);
    await expect(readZipEntries(new Blob([bytes]))).rejects.toThrow('Zip64');
  });
});

describe('ZipWriter', () => {
  it('writes a zip the reader understands, with the right checksum', async () => {
    const w = new ZipWriter();
    w.add('é/a.txt', new TextEncoder().encode('hello'));
    w.add('empty', new Uint8Array());
    const zip = w.finish();
    const entries = await readZipEntries(zip);
    expect(entries.map((e) => e.name)).toEqual(['é/a.txt', 'empty']);
    expect(await text(await zipEntryStream(zip, entries[0]))).toBe('hello');
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('lets go of the bytes of an entry as soon as it is added', async () => {
    const w = new ZipWriter();
    const bytes = new TextEncoder().encode('hello');
    w.add('a', bytes);
    bytes.fill(0);
    const zip = w.finish();
    const [entry] = await readZipEntries(zip);
    expect(await text(await zipEntryStream(zip, entry))).toBe('hello');
  });
});

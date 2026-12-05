import { describe, expect, it } from 'vitest';
import { sniff, sniffFile } from './sniff';

const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

describe('sniffFile', () => {
  it('recognizes SQLite, zip, JSON and XML by content', () => {
    expect(sniffFile(bytes('SQLite format 3\0rest'))).toBe('sqlite');
    expect(sniffFile(bytes('PK\x03\x04rest'))).toBe('zip');
    expect(sniffFile(bytes('PK\x05\x06'))).toBe('zip');
    expect(sniffFile(bytes('  \n{"a":1}'))).toBe('json');
    expect(sniffFile(bytes('[1]'))).toBe('json');
    expect(sniffFile(bytes('<?xml version="1.0"?>'))).toBe('xml');
    expect(sniffFile(Uint8Array.from([0xef, 0xbb, 0xbf, 0x7b]))).toBe('json');
  });
  it('says unknown for anything else', () => {
    expect(sniffFile(bytes('hello'))).toBe('unknown');
    expect(sniffFile(new Uint8Array())).toBe('unknown');
  });
  it('reads the start of a file', async () => {
    expect(await sniff(new Blob(['SQLite format 3\0abc']))).toBe('sqlite');
  });
});

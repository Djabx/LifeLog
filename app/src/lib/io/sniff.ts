/** What a file the person picked is, read from its first bytes (iOS hides files by extension, so the name is not enough). */
export type FileKind = 'sqlite' | 'zip' | 'json' | 'xml' | 'unknown';

const ascii = (b: Uint8Array, n: number) => String.fromCharCode(...b.subarray(0, n));

export function sniffFile(head: Uint8Array): FileKind {
  if (ascii(head, 16) === 'SQLite format 3\0') return 'sqlite';
  if (head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05)) return 'zip';
  // Skip a UTF-8 byte order mark and blanks.
  let i = head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf ? 3 : 0;
  while (i < head.length && (head[i] === 0x20 || head[i] === 0x0a || head[i] === 0x0d || head[i] === 0x09)) i++;
  if (head[i] === 0x7b || head[i] === 0x5b) return 'json';
  if (head[i] === 0x3c) return 'xml';
  return 'unknown';
}

/** Reads the start of a file and tells what it is. */
export async function sniff(file: Blob): Promise<FileKind> {
  return sniffFile(new Uint8Array(await file.slice(0, 64).arrayBuffer()));
}

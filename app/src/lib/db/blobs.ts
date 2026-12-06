/**
 * Where the files attached to entries are kept, by the SHA-256 of their content (so the same
 * file attached twice is stored once). Separate from the SQLite database: a file can weigh
 * megabytes, and a database page cache or an export should not have to carry it.
 */
export interface BlobStore {
  put(sha: string, bytes: Uint8Array): Promise<void>;
  get(sha: string): Promise<Uint8Array | null>;
  remove(sha: string): Promise<void>;
  /** Every stored name, to find files nothing refers to any more. */
  list(): Promise<string[]>;
}

/** Kept in memory only: tests, and the browsers that cannot keep files on the device. */
export class MemoryBlobs implements BlobStore {
  private files = new Map<string, Uint8Array>();
  async put(sha: string, bytes: Uint8Array) {
    this.files.set(sha, bytes.slice());
  }
  async get(sha: string) {
    return this.files.get(sha)?.slice() ?? null;
  }
  async remove(sha: string) {
    this.files.delete(sha);
  }
  async list() {
    return [...this.files.keys()];
  }
}

/** Files in the browser's origin-private file system (works in a dedicated worker). */
export class OpfsBlobs implements BlobStore {
  private constructor(private readonly dir: FileSystemDirectoryHandle) {}

  static async open(): Promise<OpfsBlobs> {
    const root = await navigator.storage.getDirectory();
    return new OpfsBlobs(await root.getDirectoryHandle('lifelog-blobs', { create: true }));
  }

  async put(sha: string, bytes: Uint8Array) {
    const handle = await (await this.dir.getFileHandle(sha, { create: true })).createSyncAccessHandle();
    try {
      handle.truncate(0);
      handle.write(bytes, { at: 0 });
      handle.flush();
    } finally {
      handle.close();
    }
  }

  async get(sha: string) {
    try {
      const file = await (await this.dir.getFileHandle(sha)).getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotFoundError') return null;
      throw e;
    }
  }

  async remove(sha: string) {
    try {
      await this.dir.removeEntry(sha);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'NotFoundError')) throw e;
    }
  }

  async list() {
    const names: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for await (const name of (this.dir as any).keys()) names.push(name as string);
    return names;
  }
}

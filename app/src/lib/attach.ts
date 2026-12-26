import { db } from './db/client';
import { fmtNumber, t } from './i18n/index.svelte';
import { toast } from './state.svelte';
import { download } from './io/download';
import { fetchFile } from './sync/client';
import type { Attachment } from './db/attachments';

/** A file chosen for an entry that is not saved yet: attached once it is. */
export interface PendingFile {
  name: string;
  mime: string;
  bytes: Uint8Array;
  thumb: string | null;
}

const THUMB = 160;

/** « 3,4 Mo » / « 3.4 MB »: sizes in human units. */
export function fmtBytes(n: number): string {
  if (n < 1024) return `${fmtNumber(n, 0)} ${t('bytes.b')}`;
  if (n < 1024 ** 2) return `${fmtNumber(n / 1024, 0)} ${t('bytes.kb')}`;
  if (n < 1024 ** 3) return `${fmtNumber(n / 1024 ** 2, 1)} ${t('bytes.mb')}`;
  return `${fmtNumber(n / 1024 ** 3, 1)} ${t('bytes.gb')}`;
}

/** A small JPEG preview of a photo, or null (not an image, or the browser cannot decode it). */
export async function makeThumb(file: File): Promise<string | null> {
  if (!file.type.startsWith('image/') || typeof createImageBitmap !== 'function') return null;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, THUMB / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    canvas.getContext('2d')?.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const url = canvas.toDataURL('image/jpeg', 0.7);
    return url.startsWith('data:image/') ? url : null;
  } catch {
    return null;
  }
}

export async function readFile(file: File): Promise<PendingFile> {
  return {
    name: file.name,
    mime: file.type,
    bytes: new Uint8Array(await file.arrayBuffer()),
    thumb: await makeThumb(file),
  };
}

/** The sentence for a refused attachment (the worker's `attachment:<code>` error), or the error's own text. */
export function attachError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const m = /^attachment:(tooBig|full|noEvent)$/.exec(msg);
  if (!m) return msg;
  return m[1] === 'tooBig' ? t('attach.err.tooBig') : m[1] === 'full' ? t('attach.err.full') : t('attach.err.noEvent');
}

/** Attaches files to a saved entry; the ones refused are reported, the others kept. */
export async function attachAll(eventId: string, files: PendingFile[]): Promise<void> {
  for (const f of files) {
    try {
      await db.write('addAttachment', eventId, f);
    } catch (e) {
      toast(`${f.name}: ${attachError(e)}`, {}, 8000);
    }
  }
}

/** A file's content: from this device, else from the server, or why it cannot be had (see `fetchFile`). */
export async function fileBytes(a: Attachment): Promise<Uint8Array | 'gone' | 'away'> {
  const read = await db.call('readAttachment', a.id);
  if (read) return read.bytes;
  return fetchFile(a.sha256);
}

/** Hands a stored file to the browser as a download. */
export async function downloadAttachment(a: Attachment): Promise<void> {
  const bytes = await fileBytes(a);
  if (typeof bytes === 'string') {
    toast(t(`attach.err.${bytes}`));
    return;
  }
  download(bytes as unknown as BlobPart, a.name, a.mime || 'application/octet-stream');
}

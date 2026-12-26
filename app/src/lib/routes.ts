import { fileBytes } from './attach';
import type { Attachment } from './db/attachments';
import { drawing, miniature, type Drawing } from './io/track';

/** The last routes read, by content: going back and forth between two outings does not read them again. */
const recent = new Map<string, Drawing>();
const KEPT = 3;

/** A route file ready to draw, or why it cannot be: its content is lost or out of reach, or shows no route. */
export async function routeOf(file: Attachment): Promise<Drawing | 'gone' | 'away' | 'empty' | 'unsupported'> {
  const known = recent.get(file.sha256);
  if (known) return known;
  const bytes = await fileBytes(file);
  const d = typeof bytes === 'string' ? bytes : drawing(bytes);
  if (typeof d === 'string') return d;
  recent.set(file.sha256, d);
  if (recent.size > KEPT) recent.delete(recent.keys().next().value!);
  return d;
}

export const MINI = 92;
type Mini = [colour: string, path: string][];
/** The last miniatures drawn, about 2 KB each: enough for a long scroll, whatever the size of the journal. */
const minis = new Map<string, Mini>();
const MINIS_KEPT = 200;
let queue: Promise<unknown> = Promise.resolve();

/** The miniature of a route, read one file at a time so that a long journal stays smooth. */
export function miniOf(file: Attachment): Promise<Mini | null> {
  const known = minis.get(file.sha256);
  if (known) return Promise.resolve(known);
  const next = queue.then(async () => {
    const bytes = minis.has(file.sha256) ? 'gone' : await fileBytes(file);
    const d = typeof bytes === 'string' ? bytes : drawing(bytes);
    if (typeof d !== 'string') minis.set(file.sha256, miniature(d, MINI));
    if (minis.size > MINIS_KEPT) minis.delete(minis.keys().next().value!);
    return minis.get(file.sha256) ?? null;
  });
  queue = next.catch(() => null);
  return next;
}

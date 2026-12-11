/**
 * Import of a Strava export (zip). The zip is big (hundreds of traces): it is sent to the server,
 * which reads it and writes the entries; this device only chooses where each type of activity goes.
 */
import { t } from '../i18n/index.svelte';
import type { ZipEntry } from './zip';
import type { Tracker, TrackerField } from '../types';
import { matchTraceFields, TRACE_SLOTS, type FieldTarget, type TraceSlot } from './trace-import';

/** An export has `activities.csv` and an `activities/` folder. */
export function isStravaExport(entries: Pick<ZipEntry, 'name'>[]): boolean {
  return entries.some((e) => e.name === 'activities.csv') && entries.some((e) => e.name.startsWith('activities/'));
}

export interface TypeCount {
  type: string;
  count: number;
  with_file: number;
}
export interface Summary {
  activities: number;
  with_file: number;
  types: TypeCount[];
  first: string | null;
  last: string | null;
}
export interface Progress {
  state: 'analyzed' | 'running' | 'done' | 'failed';
  done: number;
  total: number;
  added: number;
  updated: number;
  unchanged: number;
  skipped: number;
  no_file: number;
  unreadable: number;
  unreadable_names: string[];
  trackers_created: number;
  files_kept: number;
  files_dropped: number;
  error: string | null;
}

/** What is done with one type: left out, put in a tracker, or a tracker made for it. */
export type Choice = { kind: 'skip' } | { kind: 'new'; name: string } | { kind: 'tracker'; id: string };

export interface MappingEntry {
  tracker_id?: string;
  fields?: Partial<Record<TraceSlot, FieldTarget | null>>;
  create?: { name: string; icon: string | null; group: string | null; fields: [string, string, string] };
  span?: boolean;
}

/** A first choice per type: an existing tracker with the type's name, else a new one. */
export function defaultChoices(
  types: string[],
  trackers: Pick<Tracker, 'id' | 'name' | 'archived_at'>[],
): Record<string, Choice> {
  const out: Record<string, Choice> = {};
  for (const type of types) {
    const same = trackers.find((t) => !t.archived_at && t.name.trim().toLowerCase() === type.trim().toLowerCase());
    out[type] = same ? { kind: 'tracker', id: same.id } : { kind: 'new', name: type };
  }
  return out;
}

/** The body of `/run`. */
export function buildMapping(
  choices: Record<string, Choice>,
  fields: Pick<TrackerField, 'id' | 'name' | 'unit' | 'tracker_id'>[],
  spanOf: (trackerId: string) => boolean,
  slotName: (id: TraceSlot, fallback: string) => string,
  group: string | null = null,
): Record<string, MappingEntry> {
  const out: Record<string, MappingEntry> = {};
  for (const [type, c] of Object.entries(choices)) {
    if (c.kind === 'skip') continue;
    if (c.kind === 'new') {
      const names = TRACE_SLOTS.map((s) => slotName(s.id, s.name)) as [string, string, string];
      out[type] = { create: { name: c.name.trim() || type, icon: '🗺️', group, fields: names } };
    } else {
      out[type] = {
        tracker_id: c.id,
        fields: matchTraceFields(fields.filter((f) => f.tracker_id === c.id)),
        span: spanOf(c.id),
      };
    }
  }
  return out;
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = res.statusText;
    try {
      msg = (await res.json()).error ?? msg;
    } catch {
      /* not JSON */
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

/** Sends the zip (with the progress of the upload) and gets what it holds; `signal` stops it. */
export function upload(
  file: Blob,
  onprogress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<{ id: string; summary: Summary }> {
  return uploadFile('/api/v1/import/strava', file, onprogress, signal);
}

/** Sends a file as the body of a POST (with the progress of the upload) and reads the JSON answer. */
export function uploadFile<T>(
  url: string,
  file: Blob,
  onprogress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => e.lengthComputable && onprogress(e.loaded / e.total);
    xhr.onerror = () => reject(new Error(t('strava.network')));
    xhr.onabort = () => reject(new Error('aborted'));
    xhr.onload = () => {
      let body: { error?: string } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as T);
      else reject(new Error(body.error ?? xhr.statusText));
    };
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });
}

export async function run(id: string, mapping: Record<string, MappingEntry>, keepFiles: boolean): Promise<void> {
  const res = await fetch(`/api/v1/import/strava/${id}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ mapping, keep_files: keepFiles }),
  });
  if (!res.ok) await json(res);
}

export async function status(id: string): Promise<Progress> {
  return json<Progress>(await fetch(`/api/v1/import/strava/${id}`, { credentials: 'same-origin' }));
}

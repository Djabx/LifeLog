/**
 * Import of a Strava export (zip). The zip is big (hundreds of traces): it is sent to the server,
 * which reads it and writes the entries; this device only chooses where each type of activity goes.
 */
import { t } from '@app/lib/i18n/index.svelte';
import { uploadFile } from '@app/lib/io/upload';
import type { ZipEntry } from '@app/lib/io/zip';
import type { Tile, TileField } from '@app/lib/types';
import { iconForType, MANIFESTS } from '@app/lib/connectors/manifest';
import { matchTraceFields, TRACE_SLOTS, type FieldTarget, type TraceSlot } from '@app/lib/io/trace-import';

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
  tiles_created: number;
  files_kept: number;
  files_dropped: number;
  error: string | null;
}

/** What is done with one type: left out, put in a tile, or a tile made for it. */
export type Choice = { kind: 'skip' } | { kind: 'new'; name: string } | { kind: 'tile'; id: string };

export interface MappingEntry {
  tile_id?: string;
  fields?: Partial<Record<TraceSlot, FieldTarget | null>>;
  create?: {
    name: string;
    icon: string | null;
    group: string | null;
    fields: [string, string, string];
  };
  span?: boolean;
}

/** A first choice per type: an existing tile with the type's name, else a new one. */
export function defaultChoices(
  types: string[],
  tiles: Pick<Tile, 'id' | 'name' | 'archived_at'>[],
): Record<string, Choice> {
  const out: Record<string, Choice> = {};
  for (const type of types) {
    const same = tiles.find((t) => !t.archived_at && t.name.trim().toLowerCase() === type.trim().toLowerCase());
    out[type] = same ? { kind: 'tile', id: same.id } : { kind: 'new', name: type };
  }
  return out;
}

/** The icon of the tile made for an activity type: the manifest's (run, ride...), else Strava's own. */
export const iconOfType = (type: string): string => iconForType(MANIFESTS.strava, type);

/** The body of `/run`. */
export function buildMapping(
  choices: Record<string, Choice>,
  fields: Pick<TileField, 'id' | 'name' | 'unit' | 'tile_id'>[],
  spanOf: (tileId: string) => boolean,
  slotName: (id: TraceSlot, fallback: string) => string,
  group: string | null = null,
): Record<string, MappingEntry> {
  const out: Record<string, MappingEntry> = {};
  for (const [type, c] of Object.entries(choices)) {
    if (c.kind === 'skip') continue;
    if (c.kind === 'new') {
      const names = TRACE_SLOTS.map((s) => slotName(s.id, s.name)) as [string, string, string];
      out[type] = {
        create: {
          name: c.name.trim() || type,
          icon: iconOfType(type),
          group,
          fields: names,
        },
      };
    } else {
      out[type] = {
        tile_id: c.id,
        fields: matchTraceFields(fields.filter((f) => f.tile_id === c.id)),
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

/**
 * Import of an Apple Health export through the server: the export can weigh gigabytes, so it is
 * sent as it is and read there. This device only chooses where each type goes.
 */
import type { Aggregation } from './catalog';
import { uploadFile } from '@app/lib/io/upload';

export interface TypeSummary {
  key: string;
  count: number;
  first: string;
  last: string;
  sources: string[];
  /** Raw unit of the samples, for quantities. */
  unit: string;
}

export interface Scan {
  total: number;
  sources: string[];
  types: TypeSummary[];
}

export interface Created {
  key: string;
  tile_id: string;
  /** Slot id → id of the field made for it. */
  fields: Record<string, string>;
}

export interface Progress {
  state: 'analyzed' | 'running' | 'done' | 'failed';
  phase: 'reading' | 'writing' | '';
  done: number;
  total: number;
  added: number;
  updated: number;
  unchanged: number;
  skipped: number;
  ignored: number;
  created: Created[];
  error: string | null;
}

export interface MappingEntry {
  tile_id?: string;
  create?: {
    name: string;
    icon: string | null;
    group: string | null;
    fields: { slot: string; name: string; unit: string | null }[];
  };
  fields?: Record<string, string | null>;
  aggregation: Aggregation;
  span: boolean;
}

export interface RunRequest {
  mapping: Record<string, MappingEntry>;
  filter: { from?: string; to?: string; sources: string[] };
  /** Also bring back the samples erased for good (lifts their erasure). */
  restore_erased?: boolean;
}

/** An Apple Health export is a zip holding `export.xml`, or that XML alone. */
export function looksLikeHealth(names: string[]): boolean {
  return names.some((n) => /(^|\/)export\.xml$/i.test(n));
}

export function upload(
  file: Blob,
  onprogress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<{ id: string; scan: Scan }> {
  return uploadFile('/api/v1/import/health', file, onprogress, signal);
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

export async function run(id: string, req: RunRequest): Promise<void> {
  const res = await fetch(`/api/v1/import/health/${id}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(req),
  });
  if (!res.ok) await json(res);
}

export async function status(id: string): Promise<Progress> {
  return json<Progress>(await fetch(`/api/v1/import/health/${id}`, { credentials: 'same-origin' }));
}

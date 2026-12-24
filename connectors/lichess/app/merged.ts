/** Where the merged tiles went, in the meta table (ADR 0067). */
export const MERGED_KEY = 'lichess.merged';

export interface Merged {
  /** The tile that was kept. */
  tile: string;
  /** The field of that tile that took each field of the merged one, in their order (null: not kept). */
  fields: (string | null)[];
  /** The fields of the merged tile, in their order. */
  from: string[];
}

export function readMerged(raw: string | null | undefined): Record<string, Merged> {
  try {
    return raw ? (JSON.parse(raw) as Record<string, Merged>) : {};
  } catch {
    return {};
  }
}

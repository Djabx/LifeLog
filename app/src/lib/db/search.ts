/** Events of every tile found by the words of their note (ADR 0086). */
import { toEvent } from './common';
import { searchWords, fold } from '../domain/fold';
import type { LifeEvent, Row } from '../types';
import type { Sql } from './sql';

/** Letters with their accented forms; any other letter only has its two cases. */
const FORMS: Record<string, string> = {
  a: 'aAàÀâÂäÄáÁãÃåÅ',
  c: 'cCçÇ',
  e: 'eEéÉèÈêÊëË',
  i: 'iIîÎïÏíÍìÌ',
  n: 'nNñÑ',
  o: 'oOôÔöÖóÓòÒõÕ',
  u: 'uUùÙûÛüÜúÚ',
  y: 'yYýÝÿŸ',
};

/** A `GLOB` pattern for « the text holds this word », ignoring case and accents. */
export function globPattern(word: string): string {
  const chars = [...word].map((c) => {
    if (FORMS[c]) return `[${FORMS[c]}]`;
    // Alone in a class, these lose their special meaning.
    if (c === '*' || c === '?' || c === '[') return `[${c}]`;
    const up = c.toUpperCase();
    return up === c || up.length !== c.length ? c : `[${c}${up}]`;
  });
  return `*${chars.join('')}*`;
}

/** Shortest search that reads the events: one letter would match nearly all of them. */
export const MIN_SEARCH = 2;

export interface EventHits {
  /** Newest first. */
  events: LifeEvent[];
  /** There are older matches. */
  more: boolean;
}

/**
 * Live events whose note holds the words of `query` (a word may also be in the tile's name, not
 * all of them), newest first. An entry folded into another one (`same_as`) is found as that one.
 */
export function searchEvents(sql: Sql, query: string, limit: number): EventHits {
  const words = searchWords(query);
  if (words.join('').length < MIN_SEARCH) return { events: [], more: false };
  const tiles = sql.all<{ id: string; name: string }>('SELECT id, name FROM tile WHERE deleted_at IS NULL');
  const args: unknown[] = [];
  const inNote = words.map(globPattern);
  const where: string[] = words.map((w, i) => {
    const ids = tiles.filter((tile) => fold(tile.name).includes(w)).map((tile) => tile.id);
    args.push(inNote[i]);
    if (!ids.length) return 'e.note GLOB ?';
    args.push(JSON.stringify(ids));
    return '(e.note GLOB ? OR e.tile_id IN (SELECT value FROM json_each(?)))';
  });
  where.push(`(${inNote.map(() => 'e.note GLOB ?').join(' OR ')})`);
  args.push(...inNote);
  // One extra to know whether there are more, and room for the facts that match twice.
  const rows = sql.all<Row>(
    `SELECT COALESCE(p.id, e.id) AS id, e.tile_id, COALESCE(p.occurred_at, e.occurred_at) AS occurred_at,
            COALESCE(p.tz_offset, e.tz_offset) AS tz_offset, CASE WHEN p.id IS NULL THEN e.measures ELSE p.measures END AS measures,
            e.note, CASE WHEN p.id IS NULL THEN e.ended_at ELSE p.ended_at END AS ended_at,
            CASE WHEN p.id IS NULL THEN e.source ELSE p.source END AS source,
            COALESCE(p.created_at, e.created_at) AS created_at
     FROM event e
     JOIN tile t ON t.id = e.tile_id AND t.deleted_at IS NULL
     LEFT JOIN event p ON p.id = e.same_as AND p.deleted_at IS NULL AND p.same_as IS NULL AND p.tile_id = e.tile_id
     WHERE e.deleted_at IS NULL AND ${where.join(' AND ')}
     ORDER BY 3 DESC, 1 DESC LIMIT ?`,
    [...args, 2 * limit + 1],
  );
  const seen = new Set<unknown>();
  const found = rows.filter((r) => !seen.has(r.id) && seen.add(r.id));
  // A full read may hold older matches even when the duplicates leave it short.
  const full = rows.length > 2 * limit;
  return { events: found.slice(0, limit).map(toEvent), more: full || found.length > limit };
}

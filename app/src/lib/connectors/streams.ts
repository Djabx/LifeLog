import { t } from '../i18n/index.svelte';
import type { Key } from '../i18n/fr';
import { formatDisplay } from '../domain/display';
import type { FieldInput, TrackerField, TrackerInput } from '../types';
import type { Manifest, Stream } from './manifest';

/** The few things making a tracker needs from the database, so tests can stand in for it. */
export interface Maker {
  saveTracker(input: TrackerInput & { id?: string }, fields: (FieldInput & { id?: string })[]): Promise<{ id: string }>;
  listFields(id: string): Promise<TrackerField[]>;
}

/** The stream of a connector by its key. */
export const streamByKey = (m: Manifest, key: string): Stream | undefined => m.streams?.find((s) => s.key === key);

/**
 * The stream a link feeds, from the settings chosen for it: the one whose `settings` all match, or
 * the first one when none says anything (a connector with one stream has nothing to match).
 */
export function streamOf(m: Manifest, settings: Record<string, unknown>): Stream | undefined {
  const all = m.streams ?? [];
  return (
    all.find((s) => s.settings && Object.entries(s.settings).every(([k, v]) => settings[k] === v)) ??
    all.find((s) => !s.settings) ??
    all[0]
  );
}

/** The stream a link feeds, from the settings it was made with (the other way round of `streamOf`). */
export function streamOfLink(m: Manifest, settings: Record<string, unknown>): Stream | undefined {
  return (m.streams ?? []).find((s) => s.settings && Object.entries(s.settings).every(([k, v]) => settings[k] === v));
}

/** The tracker a stream makes: named from its i18n key, with its measures and, when it says so, what its tile shows. */
export async function makeTracker(stream: Stream, db: Maker): Promise<{ id: string; fields: TrackerField[] }> {
  const base: TrackerInput = {
    name: t(stream.name as Key),
    icon: stream.icon,
    color: null,
    polarity: 'neutral',
    display_mode: 'frequency',
    goal_kind: null,
    goal_count: null,
    goal_period: null,
    achievements: null,
    tile: null,
    show_next: null,
    span: null,
    display: null,
    manual: 0,
    grp: stream.group ?? null,
  };
  const made = await db.saveTracker(
    base,
    stream.fields.map((f) => ({ name: t(f.name as Key), unit: f.unit ?? null })),
  );
  const fields = await db.listFields(made.id);
  const shown = stream.display && fields[stream.display.field];
  if (stream.display && shown) {
    const display = formatDisplay({
      kind: 'measure',
      field: shown.id,
      agg: stream.display.agg,
      period: stream.display.period,
    });
    await db.saveTracker(
      { ...base, grp: undefined, id: made.id, display },
      fields.map((f) => ({ id: f.id, name: f.name, unit: f.unit })),
    );
  }
  return { id: made.id, fields };
}

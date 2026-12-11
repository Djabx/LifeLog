/**
 * Apple Health export (`export.zip` > `apple_health_export/export.xml`), read as a stream.
 *
 * The XML can weigh gigabytes, so it is tokenised chunk by chunk and only the elements that
 * matter (`Record`, `Workout`) are reported, one at a time. Everything happens on the device.
 */
import { readZipEntries, zipEntryStream } from '@app/lib/io/zip';

export interface HealthRecord {
  type: string;
  source: string;
  unit: string;
  /** ISO instants. */
  start: string;
  end: string;
  /** Offset of the start in minutes (+60 for Paris in winter). */
  tz: number;
  /** As written: a number for quantities, an identifier for categories. */
  value: string | null;
  /** Local date (yyyy-mm-dd) of the start, as the person lived it. */
  day: string;
}

export interface HealthWorkout {
  activity: string;
  source: string;
  start: string;
  end: string;
  tz: number;
  day: string;
  durationMin: number | null;
  distanceKm: number | null;
  energyKcal: number | null;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  return s.includes('&')
    ? s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
        if (e[0] === '#') {
          const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
          return Number.isFinite(n) ? String.fromCodePoint(n) : m;
        }
        return ENTITIES[e] ?? m;
      })
    : s;
}

/** « 2026-12-03 21:40:00 +0100 » → instant, offset in minutes and local day. */
export function parseAppleDate(s: string): { iso: string; tz: number; day: string } | null {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s*([+-])(\d{2}):?(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const t = Date.parse(`${m[1]}T${m[2]}${m[3]}${m[4]}:${m[5]}`);
  if (Number.isNaN(t)) return null;
  const tz = (m[3] === '-' ? -1 : 1) * (Number(m[4]) * 60 + Number(m[5]));
  return { iso: new Date(t).toISOString(), tz, day: m[1] };
}

interface Tag {
  name: string;
  attrs: Record<string, string>;
  close: boolean;
  selfClosing: boolean;
}

function parseTag(body: string): Tag | null {
  const close = body.startsWith('/');
  const m = /^\/?\s*([\w:.-]+)/.exec(body);
  if (!m) return null;
  const attrs: Record<string, string> = {};
  if (!close) {
    const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let a: RegExpExecArray | null;
    while ((a = re.exec(body))) attrs[a[1]] = decodeEntities(a[2] ?? a[3] ?? '');
  }
  return { name: m[1], attrs, close, selfClosing: body.endsWith('/') };
}

const KM: Record<string, number> = { km: 1, m: 0.001, mi: 1.609344, ft: 0.0003048 };
const MIN: Record<string, number> = { min: 1, s: 1 / 60, h: 60, hr: 60 };
const KCAL: Record<string, number> = { kcal: 1, Cal: 1, kJ: 1 / 4.184, cal: 0.001 };

function scaled(v: string | undefined, unit: string | undefined, table: Record<string, number>): number | null {
  if (v === undefined || v === '') return null;
  const n = Number(v);
  const f = table[unit ?? ''];
  return Number.isFinite(n) && f !== undefined ? n * f : null;
}

/**
 * Feed it text chunks in order; it calls back for each `Record` and `Workout`. Elements are
 * read from their tags only (the file is machine-written), without building a tree.
 */
export class HealthReader {
  private buf = '';
  private workout: { w: HealthWorkout; dist: number | null; energy: number | null } | null = null;
  /** Elements reported so far, to show progress. */
  elements = 0;

  constructor(
    private onRecord: (r: HealthRecord) => void,
    private onWorkout: (w: HealthWorkout) => void,
  ) {}

  write(chunk: string): void {
    this.buf += chunk;
    let pos = 0;
    for (;;) {
      const lt = this.buf.indexOf('<', pos);
      if (lt < 0) {
        pos = this.buf.length;
        break;
      }
      const rest = this.buf.startsWith('<!--', lt)
        ? this.skip(lt, '-->')
        : this.buf.startsWith('<?', lt)
          ? this.skip(lt, '?>')
          : this.buf.startsWith('<!DOCTYPE', lt)
            ? this.doctype(lt)
            : this.buf.startsWith('<![CDATA[', lt)
              ? this.skip(lt, ']]>')
              : this.tag(lt);
      if (rest < 0) {
        pos = lt; // incomplete: wait for more text
        break;
      }
      pos = rest;
    }
    this.buf = this.buf.slice(pos);
  }

  private skip(from: number, end: string): number {
    const i = this.buf.indexOf(end, from);
    return i < 0 ? -1 : i + end.length;
  }

  private doctype(from: number): number {
    const bracket = this.buf.indexOf('[', from);
    const gt = this.buf.indexOf('>', from);
    if (gt < 0) return -1;
    if (bracket >= 0 && bracket < gt) return this.skip(bracket, ']>');
    return gt + 1;
  }

  private tag(from: number): number {
    let quote = '';
    for (let i = from + 1; i < this.buf.length; i++) {
      const c = this.buf[i];
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '>') {
        const t = parseTag(this.buf.slice(from + 1, i));
        if (t) this.element(t);
        return i + 1;
      }
    }
    return -1;
  }

  private element(t: Tag): void {
    if (t.close) {
      if (t.name === 'Workout') this.endWorkout();
      return;
    }
    if (t.name === 'Record') this.record(t.attrs);
    else if (t.name === 'Workout') {
      this.workout = this.startWorkout(t.attrs);
      if (t.selfClosing) this.endWorkout();
    } else if (t.name === 'WorkoutStatistics' && this.workout) this.statistics(t.attrs);
  }

  private record(a: Record<string, string>): void {
    const s = parseAppleDate(a.startDate ?? '');
    const e = parseAppleDate(a.endDate ?? '') ?? s;
    if (!a.type || !s || !e) return;
    this.elements++;
    this.onRecord({
      type: a.type,
      source: a.sourceName ?? '',
      unit: a.unit ?? '',
      start: s.iso,
      end: e.iso,
      tz: s.tz,
      value: a.value ?? null,
      day: s.day,
    });
  }

  private startWorkout(a: Record<string, string>) {
    const s = parseAppleDate(a.startDate ?? '');
    const e = parseAppleDate(a.endDate ?? '') ?? s;
    if (!s || !e || !a.workoutActivityType) return null;
    return {
      w: {
        activity: a.workoutActivityType,
        source: a.sourceName ?? '',
        start: s.iso,
        end: e.iso,
        tz: s.tz,
        day: s.day,
        durationMin: scaled(a.duration, a.durationUnit ?? 'min', MIN),
        distanceKm: scaled(a.totalDistance, a.totalDistanceUnit, KM),
        energyKcal: scaled(a.totalEnergyBurned, a.totalEnergyBurnedUnit, KCAL),
      },
      dist: null,
      energy: null,
    };
  }

  /** Newer exports give the distance and the energy as statistics under the workout. */
  private statistics(a: Record<string, string>): void {
    const w = this.workout;
    if (!w) return;
    const type = a.type ?? '';
    if (type.startsWith('HKQuantityTypeIdentifierDistance') && w.dist === null) w.dist = scaled(a.sum, a.unit, KM);
    else if (type === 'HKQuantityTypeIdentifierActiveEnergyBurned' && w.energy === null)
      w.energy = scaled(a.sum, a.unit, KCAL);
  }

  private endWorkout(): void {
    const w = this.workout;
    this.workout = null;
    if (!w) return;
    this.elements++;
    this.onWorkout({ ...w.w, distanceKm: w.w.distanceKm ?? w.dist, energyKcal: w.w.energyKcal ?? w.energy });
  }
}

export class HealthFileError extends Error {
  constructor(public code: 'notZip' | 'noExport') {
    super(code);
  }
}

/**
 * Streams the export of a file (the zip from the Health app, or its `export.xml` alone)
 * through a reader. `onProgress` gets a ratio between 0 and 1.
 */
export async function readHealthFile(
  file: Blob & { name?: string },
  onRecord: (r: HealthRecord) => void,
  onWorkout: (w: HealthWorkout) => void,
  onProgress?: (ratio: number) => void,
  signal?: AbortSignal,
): Promise<number> {
  let stream: ReadableStream<Uint8Array>;
  let total = file.size;
  if ((file.name ?? '').toLowerCase().endsWith('.xml')) {
    stream = file.stream() as ReadableStream<Uint8Array>;
  } else {
    let entries;
    try {
      entries = await readZipEntries(file);
    } catch {
      throw new HealthFileError('notZip');
    }
    const entry = entries.find((e) => /(^|\/)export\.xml$/i.test(e.name));
    if (!entry) throw new HealthFileError('noExport');
    stream = await zipEntryStream(file, entry);
    total = entry.size;
  }
  const reader = new HealthReader(onRecord, onWorkout);
  const text = stream
    .pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>)
    .getReader();
  let done = 0;
  for (;;) {
    if (signal?.aborted) {
      await text.cancel();
      throw new DOMException('Aborted', 'AbortError');
    }
    const { value, done: end } = await text.read();
    if (end) break;
    reader.write(value);
    done += value.length;
    onProgress?.(total ? Math.min(1, done / total) : 0);
  }
  return reader.elements;
}

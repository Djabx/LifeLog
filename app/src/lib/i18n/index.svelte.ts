import { fr, type Key } from './fr';
import { en } from './en';
import { breakdown } from '../domain/time';

export type Lang = 'fr' | 'en';

/** The strings of the connectors: `connectors/<id>/i18n/<lang>.json`, found by the build. */
function fromConnectors(files: Record<string, Record<string, string>>): Record<string, string> {
  return Object.assign({}, ...Object.values(files));
}
const frAll: Record<string, string> = {
  ...fr,
  ...fromConnectors(
    import.meta.glob<Record<string, string>>('../../../../connectors/*/i18n/fr.json', {
      eager: true,
      import: 'default',
    }),
  ),
};
const enAll: Record<string, string> = {
  ...en,
  ...fromConnectors(
    import.meta.glob<Record<string, string>>('../../../../connectors/*/i18n/en.json', {
      eager: true,
      import: 'default',
    }),
  ),
};
const dicts: Record<Lang, Record<string, string>> = { fr: frAll, en: enAll };

function initialLang(): Lang {
  try {
    const saved = localStorage.getItem('lifelog.lang');
    if (saved === 'fr' || saved === 'en') return saved;
  } catch {
    /* stockage indisponible */
  }
  return typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('fr') ? 'fr' : 'en';
}

export const i18n = $state({ lang: initialLang() as Lang });

export function setLang(lang: Lang) {
  i18n.lang = lang;
  try {
    localStorage.setItem('lifelog.lang', lang);
  } catch {
    /* ignore */
  }
  document.documentElement.lang = lang;
}

/** Whether `lang` has a string for `key` (the app's own or a connector's). */
export function hasKey(key: string, lang: Lang): boolean {
  return key in dicts[lang];
}

/** The translation of `key`, or `fallback` when the key does not exist. */
export function tOr(key: string, fallback: string): string {
  const v = t(key as Key);
  return v === key ? fallback : v;
}

export function t(key: Key, params: Record<string, string | number> = {}): string {
  const s = dicts[i18n.lang][key] ?? frAll[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => (k in params ? String(params[k]) : `{${k}}`));
}

export function locale(): string {
  return i18n.lang === 'fr' ? 'fr-FR' : 'en-GB';
}

export function fmtNumber(n: number, digits = 2): string {
  return new Intl.NumberFormat(locale(), { maximumFractionDigits: digits }).format(n);
}

/** A large number in little room: « 12 k ». */
export function fmtCompact(n: number): string {
  return new Intl.NumberFormat(locale(), { notation: 'compact', maximumSignificantDigits: 2 }).format(n);
}

export function fmtDateTime(iso: string | number): string {
  return new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

/** End of a period: the time alone on the start's day, with the date when it ends another day. */
export function fmtEnd(startIso: string | number, endIso: string | number): string {
  const same = new Date(startIso).toDateString() === new Date(endIso).toDateString();
  return same ? fmtTime(Date.parse(String(endIso))) : fmtDateTime(endIso);
}

export function fmtDate(iso: string | number): string {
  return new Intl.DateTimeFormat(locale(), { dateStyle: 'medium' }).format(new Date(iso));
}

/** A period key (`2026-11-30` or `2026-11`) formatted in UTC, so the day never shifts with the time zone. */
export function fmtKey(key: string, o: Intl.DateTimeFormatOptions): string {
  const d = new Date(key.length === 7 ? key + '-15T12:00:00Z' : key + 'T12:00:00Z');
  return new Intl.DateTimeFormat(locale(), { ...o, timeZone: 'UTC' }).format(d);
}

export function fmtRelative(ms: number, now = Date.now()): string {
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  const diff = (ms - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return t('time.justNow');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  return rtf.format(Math.round(diff / 86400), 'day');
}

function unit(n: number, one: Key, many: Key) {
  return t(n === 1 ? one : many, { n });
}

/**
 * Durée à l'échelle humaine : jamais de secondes. L'unité principale dépend de
 * l'ancienneté, complétée par l'unité juste en dessous si elle n'est pas nulle
 * (années et mois, mois et jours, jours et heures, heures et minutes).
 * Ex. « 20 ans », « 1 mois et 3 jours », « 3 jours et 4 heures », « 12 minutes ».
 * short : the main unit only (« 1 mois »).
 */
export function humanDuration(from: number, to: number, short = false): string {
  const b = breakdown(from, to);
  const units: [number, Key, Key][] = [
    [b.years, 'dur.year', 'dur.years'],
    [b.months, 'dur.month', 'dur.months'],
    [b.days, 'dur.day', 'dur.days'],
    [b.hours, 'dur.hour', 'dur.hours'],
    [b.minutes, 'dur.minute', 'dur.minutes'],
  ];
  const i = units.findIndex(([n]) => n > 0);
  if (i < 0) return t('dur.lessThanMinute');
  const top = unit(...units[i]);
  const next = units[i + 1];
  return !short && next && next[0] > 0 ? `${top} ${t('dur.and')} ${unit(...next)}` : top;
}

/**
 * Length of a period, on a clock: « 7 h 25 », « 7 h », « 45 min ». Never seconds. From 48 h
 * on it reads in days and hours (« 17 j 16 h », « 3 j »), minutes dropped: « 424 h 47 » is
 * not a human scale.
 */
export function clockDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h >= 48) {
    const d = Math.floor(h / 24);
    return h % 24 ? t('dur.dh', { d, h: h % 24 }) : t('dur.d', { d });
  }
  if (!h) return t('dur.m', { m });
  if (!m) return t('dur.h', { h });
  return t('dur.hm', { h, m: String(m).padStart(2, '0') });
}

/** A time of day given in minutes after midnight: « 23:10 ». */
export function fmtMinuteOfDay(min: number): string {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return new Intl.DateTimeFormat(locale(), { timeStyle: 'short', timeZone: 'UTC' }).format(Date.UTC(2026, 0, 1, 0, m));
}

/** A time of day of an instant, in local time: « 23:10 ». */
export function fmtTime(ms: number): string {
  return new Intl.DateTimeFormat(locale(), { timeStyle: 'short' }).format(ms);
}

/**
 * Countdown to a planned event. The same day: « dans 3 heures » ; then calendar days
 * (« demain », « dans 5 jours », whatever the hour) ; from a month on, the human duration
 * (« dans 1 mois et 3 jours »). `short` keeps the main unit only (« dans 1 mois ») and
 * `bare` also drops « dans » (« 1 mois », « 5 jours »), for the smallest tiles.
 */
export function untilLabel(at: number, now: number, size: 'full' | 'short' | 'bare' = 'full'): string {
  if (at - now < 60_000) return t('up.soon');
  const day = (ms: number) => {
    const d = new Date(ms);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
  };
  const days = day(at) - day(now);
  if (days === 1) return t('up.tomorrow');
  const b = breakdown(now, at);
  const d =
    days > 0 && b.years === 0 && b.months === 0
      ? unit(days, 'dur.day', 'dur.days')
      : humanDuration(now, at, size !== 'full');
  return size === 'bare' ? d : t('up.in', { d });
}

/** Short date of a planned event: « sam. 26 déc. », with the year when it is not this year. */
export function fmtShortDate(ms: number, now = Date.now()): string {
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(locale(), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(ms);
}

/**
 * Point de départ d'une durée : « depuis le 12 mars 2006 », ou « depuis 14:05 » le jour même.
 * fromCreation : the tile has no event yet: the duration starts at its creation.
 */
export function sinceLabel(from: number, now: number, fromCreation = false, last = false): string {
  const was = last && !fromCreation;
  if (now - from < 86_400_000 && new Date(from).toDateString() === new Date(now).toDateString()) {
    const time = new Intl.DateTimeFormat(locale(), { timeStyle: 'short' }).format(from);
    return t(fromCreation ? 'dur.createdTime' : was ? 'dur.lastTime' : 'dur.sinceTime', { time });
  }
  const date = new Intl.DateTimeFormat(locale(), { dateStyle: 'long' }).format(from);
  return t(fromCreation ? 'dur.createdDate' : was ? 'dur.lastDate' : 'dur.sinceDate', { date });
}

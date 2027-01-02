/**
 * What every connector declares about itself, in `manifests/<id>.json`: the one description of a
 * source of entries; the server's tests read the same files. Nothing here
 * does any work: it says who the connector is, where it can run, how its entries are named and
 * how to recognise them again in `event.source`.
 */

export type Kind = 'live' | 'import';
export type Auth = 'none' | 'token' | 'basic' | 'url_secret' | 'file';
/** `append`: new things are added. `reconcile`: the source is the truth (updates, trash). `import`: a file read once, ids make it idempotent. */
export type Mode = 'append' | 'reconcile' | 'import';

export interface Where {
  server: boolean;
  browser: boolean;
}

/** How to tell, from the JSON in `event.source`, that an entry comes from a connector. */
export interface Match {
  /** Keys that must be present. */
  has?: string[];
  /** At least one of these keys must be present. */
  any?: string[];
  /** Keys that must be absent. */
  absent?: string[];
  /** Keys whose value must be one of these. */
  in?: Record<string, string[]>;
  /** Keys that must have exactly this value. */
  equals?: Record<string, string>;
  /** Keys that must not have this value. */
  differs?: Record<string, string>;
}

/** Shows a field only when another one (a choice) holds one of these values. */
export interface When {
  field: string;
  in: string[];
}

/** A link under a field: a fixed `url`, or one worked out from what is typed (a named hook, see `form-hooks.ts`). */
export interface FormLink {
  label: string;
  url?: string;
  hook?: string;
  /** On its own line before the help (not inside it), as an action rather than a remark. */
  standalone?: boolean;
}

/** What a field says instead of its base when another field (a choice) has a given value. */
export interface FieldVariant {
  when: When;
  label?: string;
  placeholder?: string;
  help?: string;
  link?: FormLink;
  required?: boolean;
}

/** One of the buttons of a `choice`; picking it can also set other values (a default instance, a fixed server). */
export interface FormOption {
  value: string;
  label: string;
  icon?: string;
  set?: Record<string, string>;
}

/** A field of a connector's account form (see `ConnectorForm.svelte`). Texts are i18n keys. */
export interface FormField {
  key: string;
  /** `choice`: buttons, one at a time. `note`: a text (and link) without a value; `tone: 'warn'` makes it a banner. */
  type: 'text' | 'secret' | 'checkbox' | 'choice' | 'note';
  label?: string;
  required?: boolean;
  maxlength?: number;
  autocapitalize?: 'off';
  autocomplete?: string;
  placeholder?: string;
  /** Monospace text (addresses, tokens). */
  mono?: boolean;
  /** Kept with the values (it says which stream a link feeds) but never shown. */
  hidden?: boolean;
  /** Under the field. */
  help?: string;
  /** Instead of `help` when a secret is already kept by the server (leave empty to keep it). */
  help_stored?: string;
  link?: FormLink;
  /** Before the label of a checkbox. */
  icon?: string;
  /** A checkbox: on or off at the start. A choice: the value picked at the start (else the first). */
  default?: boolean | string;
  options?: FormOption[];
  /** A choice whose label is only for screen readers. */
  hide_label?: boolean;
  tone?: 'warn';
  /** The field is only there for these values of a choice. */
  show_when?: When;
  /** What changes (label, help, link, required) for given values of a choice; the first that matches wins. */
  variants?: FieldVariant[];
  /** The field is only valid when another (a secret) has a value, or is already stored. */
  needs?: { field: string; message: string };
}

/** Sends the form to the server: `body` maps each key to `<field>` or `<field>|<transform>` (`trim`, `instance`). */
export interface FormSubmit {
  /** Where to send it; `{id}` is the id of the thing being changed (a linked calendar). */
  path: string;
  /** `POST` (default) creates, `PATCH` changes. */
  method?: 'POST' | 'PATCH';
  /** Without it, the body holds every field of the form under its own key (text trimmed): a new field needs nothing more. */
  body?: Record<string, string>;
  /** i18n key of the sentence shown while the server checks the account. */
  busy: string;
  /** Fields to empty once it worked (secrets). */
  clear?: string[];
  /** Fixed values for some keys of the body, for given values of a choice (a service with a known server). */
  override?: { when: When; body: Record<string, string> }[];
}

export interface Form {
  intro?: string;
  outro?: string;
  fields: FormField[];
  /** Groups of checkboxes of which at least one must be on. */
  at_least_one?: string[][];
  /** For a form that creates an account with one request (`AccountForm.svelte`). */
  submit?: FormSubmit;
}

/** One kind of entries a source reads, and the tile that holds them. */
export interface Stream {
  /** Stable id inside the connector. */
  key: string;
  /** i18n key of the tile's name; `fields[].name` are i18n keys too. */
  name: string;
  icon: string;
  group?: string | null;
  /** The link settings that feed this stream. */
  settings?: Record<string, string | boolean>;
  fields: { name: string; unit?: string | null }[];
  /** The tile keeps periods: its events have an end. */
  span?: boolean;
  /** What the tile shows big: the measure at this position of `fields`, averaged or summed over a period. */
  display?: { field: number; agg: 'sum' | 'avg'; period: 'day' | 'week' | 'month' } | null;
}

/** One kind of thing a source brings (an activity type), with the icon of the tile made for it. */
export interface TypeIcon {
  key: string;
  icon: string;
  /** The labels the service uses for it, in every language it exports. */
  match: string[];
}

export interface Manifest {
  /** Points editors at `manifest.schema.json`. */
  $schema?: string;
  id: string;
  /** Smaller first: settles a source that matches several connectors, orders the source buttons. */
  priority: number;
  /** Connectors that cannot feed the same tile as this one (the server refuses the link). */
  excludes?: string[];
  /** The form to add or edit an account, for a connector that has accounts. */
  form?: Form;
  /** What can be chosen for each thing it reads (a linked calendar): shown when adding it, and to change it later. */
  settings?: Form;
  kinds: Kind[];
  icon: string;
  /** The kinds of things it brings, each with its icon (see `iconForType`). */
  types?: TypeIcon[];
  /** i18n key of the name shown for this source when the user did not name it (null: named per account). */
  origin: string | null;
  live?: Where;
  import?: Where;
  auth: Auth[];
  mode: Mode;
  schedule?: { interval_min: number; overlap: string | null };
  /** The namespace (`lifelog-lichess`…) + the parts, joined with newlines, hashed: the id of an entry (see `nameUuid`). */
  ids: { namespace: string; parts: string[]; uid_prefix?: string; epoch: boolean };
  /** The links offer to read the whole history again, which completes the events already there (ADR 0098). */
  reread?: boolean;
  /** `per`: the fields of `event.source` that tell this connector's sources apart (an account, a calendar), the first present counts. */
  source: { key: string; match: Match; per?: string[] };
  /** i18n key of the line saying how the last reading went, filled with the figures the reader returned. */
  stats?: string;
  /** The lists the reader reports for the account's diagnostic panel (games in error…). */
  diagnostics?: { key: string; title: string; tone?: 'error' | 'warn' | 'info' }[];
  /** Key of an account setting that tells accounts apart (a forge's `instance`): shown on the row and in the name of the tiles made. */
  account_detail?: string;
  /** Shown as a source button in a tile's form when the tile holds entries from it. */
  tile_button?: boolean;
  /** The streams of an account are asked of the service (the calendars of a CalDAV account), not listed in `streams`. */
  discover?: boolean;
  /** What the source reads, one stream per kind of entries, with the tile made for it (see `lib/connectors/streams.ts`). */
  streams?: Stream[];
  /** The tag given to the tiles holding this source's entries (null: none). */
  tag: string | null;
  /** Two sources of one group seeing the same outing are merged; the higher rank keeps the entry. */
  dedupe: { group: string; rank: number } | null;
}

const modules = import.meta.glob<Manifest>('../../../../connectors/*/manifest.json', {
  eager: true,
  import: 'default',
});

/** Every connector, by id. */
export const MANIFESTS: Record<string, Manifest> = Object.fromEntries(Object.values(modules).map((m) => [m.id, m]));

/** Whether the JSON of an `event.source` matches. */
export function matches(m: Match, source: Record<string, unknown>): boolean {
  // A key counts when it holds text: that is what every source writes, and what the readers always required.
  const present = (k: string) => typeof source[k] === 'string';
  return (
    (m.has ?? []).every(present) &&
    (!m.any || m.any.some(present)) &&
    (m.absent ?? []).every((k) => !present(k)) &&
    Object.entries(m.in ?? {}).every(([k, v]) => typeof source[k] === 'string' && v.includes(source[k] as string)) &&
    Object.entries(m.equals ?? {}).every(([k, v]) => source[k] === v) &&
    Object.entries(m.differs ?? {}).every(([k, v]) => source[k] !== v)
  );
}

/**
 * Which connector wins when a source matches several (a malformed one), and the order of the source
 * buttons in a tile's form: the manifests' `priority`, smaller first (the server sorts the same way).
 */
const rankOrder = (a: Manifest, b: Manifest) => a.priority - b.priority || a.id.localeCompare(b.id);
/** Every connector, in priority order. */
export const byPriority = (): Manifest[] => Object.values(MANIFESTS).sort(rankOrder);

/** The sources that get a button in a tile's form (next to the calendar and forge ones), in order. */
export const sourceButtons = (): Manifest[] =>
  Object.values(MANIFESTS)
    .filter((m) => m.tile_button && m.origin)
    .sort(rankOrder);

/** The connectors whose accounts the server keeps for them from the manifest alone (see `accounts.rs`): one account form, one `settings` form per link. */
export const accountConnectors = (): Manifest[] =>
  Object.values(MANIFESTS)
    .filter((m) => m.form?.submit?.path.startsWith('/api/v1/connectors/') && m.settings)
    .sort(rankOrder);

/** The connectors whose `source` shape matches this entry source (exactly one for a well-formed one), best first. */
export function connectorsOf(raw: string | null | undefined): Manifest[] {
  if (!raw) return [];
  let s: unknown;
  try {
    s = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!s || typeof s !== 'object') return [];
  return Object.values(MANIFESTS)
    .filter((m) => matches(m.source.match, s as Record<string, unknown>))
    .sort(rankOrder);
}

/** The SQL (SQLite) that tells, from a `source` column, which connector an entry comes from: its id, or NULL. Same rules as `matches`. */
export function sourceKindSql(column = 'source'): string {
  const get = (k: string) => `json_extract(${column}, '$.${k}')`;
  const type = (k: string) => `json_type(${column}, '$.${k}')`;
  const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
  const cases = Object.values(MANIFESTS)
    .sort(rankOrder)
    .map((m) => {
      const r = m.source.match;
      const all = [
        ...(r.has ?? []).map((k) => `${type(k)} = 'text'`),
        ...(r.any ? [`(${r.any.map((k) => `${type(k)} = 'text'`).join(' OR ')})`] : []),
        ...(r.absent ?? []).map((k) => `COALESCE(${type(k)}, '') <> 'text'`),
        ...Object.entries(r.in ?? {}).map(([k, v]) => `${get(k)} IN (${v.map(lit).join(', ')})`),
        ...Object.entries(r.equals ?? {}).map(([k, v]) => `${get(k)} = ${lit(v)}`),
        ...Object.entries(r.differs ?? {}).map(([k, v]) => `COALESCE(${get(k)}, '') <> ${lit(v)}`),
      ];
      return `WHEN ${all.join(' AND ') || '1'} THEN ${lit(m.id)}`;
    });
  return `CASE WHEN json_valid(${column}) THEN CASE ${cases.join(' ')} END END`;
}

/**
 * The SQL (SQLite) of an entry's origin group: the connector id (`source_kind`), and for a
 * connector with several sources (`source.per`) the one it comes from. Same as `originGroup`.
 */
export function originGroupSql(): string {
  const per = Object.values(MANIFESTS)
    .filter((m) => m.source.per?.length)
    .map(
      (m) =>
        `WHEN '${m.id}' THEN COALESCE(${m.source.per!.map((k) => `json_extract(source, '$.${k}')`).join(', ')}, '')`,
    );
  return `CASE WHEN source_kind IS NULL THEN '' ELSE source_kind || ':' || ${per.length ? `CASE source_kind ${per.join(' ')} ELSE '' END` : "''"} END`;
}

/**
 * The form that replaces the secrets of an account: the secret fields of its connector's form, the ones
 * it has or that its settings show (not the address of a published calendar for a CalDAV account).
 * `null` when it has none.
 */
export function secretForm(m: Manifest, settings: Record<string, unknown>, stored: string[]): Form | null {
  const all = m.form?.fields ?? [];
  // A choice that the account does not keep (CalDAV, whose server says it all) is the one the form starts with.
  const picked = (key: string) => String(settings[key] ?? all.find((f) => f.key === key)?.default ?? '');
  const fields = all
    .filter(
      (f) =>
        f.type === 'secret' &&
        (stored.includes(f.key) || !f.show_when || f.show_when.in.includes(picked(f.show_when.field))),
    )
    .map(({ show_when: _, ...f }) => f);
  return fields.length ? { fields } : null;
}

/** What a form starts with: empty text, checkboxes at their default, the first (or default) button of a choice and what it sets. */
export function formDefaults(form: Form): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const f of form.fields) {
    if (f.type === 'note') continue;
    if (f.type === 'checkbox') out[f.key] = typeof f.default === 'boolean' ? f.default : false;
    else if (f.type === 'choice') {
      const value = typeof f.default === 'string' ? f.default : (f.options?.[0]?.value ?? '');
      out[f.key] = value;
    } else out[f.key] = '';
  }
  // What a picked option sets (a default instance…) applies once the choices are known.
  for (const f of form.fields) {
    if (f.type === 'choice') Object.assign(out, f.options?.find((o) => o.value === out[f.key])?.set ?? {});
  }
  return out;
}

/** A label compared without case, accents or spacing ("Course à pied" = "course a  pied"). */
const squash = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim();

/** The type of a manifest a service label belongs to (`Run`, `Course à pied`...), if it declares it. */
export function typeOf(m: Pick<Manifest, 'types'>, label: string): TypeIcon | undefined {
  const want = squash(label);
  return m.types?.find((t) => t.match.some((x) => squash(x) === want));
}

/** The icon for a label of the service: its type's, else the connector's own. */
export const iconForType = (m: Pick<Manifest, 'types' | 'icon'>, label: string): string =>
  typeOf(m, label)?.icon ?? m.icon;

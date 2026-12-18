/**
 * What a manifest form cannot say with data alone, by name: a link worked out from what is typed,
 * and the transforms applied to a value before it is sent.
 */
import type { Form } from './manifest';
import { APPS, type HookLink } from './registry';

export type { HookLink };

type Values = Record<string, string | boolean>;

// Read when used, not when loaded: the connectors' own modules load screens that load this one.
let hooks: Record<string, (v: Values) => HookLink> | undefined;
let transforms: Record<string, (v: string) => string> | undefined;

/** Links worked out from the values of the form (`link.hook` in a manifest): the ones the connectors bring. */
export const linkHooks = () => (hooks ??= Object.assign({}, ...Object.values(APPS).map((a) => a.linkHooks ?? {})));

/** Transforms for `submit.body` (`field|transform`): `trim`, and the ones the connectors bring. */
export const bodyTransforms = () =>
  (transforms ??= Object.assign(
    { trim: (v: string) => v.trim() },
    ...Object.values(APPS).map((a) => a.transforms ?? {}),
  ));

/** The request body of a form: each key takes a field's value, through its transform, then what a choice fixes. */
export function submitBody(form: Form, values: Values): Record<string, string | boolean | null> {
  const submit = form.submit;
  const out: Record<string, string | boolean | null> = {};
  const spec =
    submit?.body ??
    Object.fromEntries(form.fields.filter((f) => f.type !== 'note').map((f) => [f.key, `${f.key}|trim`]));
  for (const [key, how] of Object.entries(spec)) {
    const [field, transform] = how.split('|');
    const v = values[field];
    out[key] = typeof v === 'boolean' ? v : transform ? bodyTransforms()[transform](String(v ?? '')) : String(v ?? '');
  }
  for (const o of submit?.override ?? [])
    if (o.when.in.includes(String(values[o.when.field] ?? ''))) Object.assign(out, o.body);
  return out;
}

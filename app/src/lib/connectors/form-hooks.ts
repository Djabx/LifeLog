/**
 * What a manifest form cannot say with data alone, by name: a link worked out from what is typed,
 * and the transforms applied to a value before it is sent.
 */
import type { Form } from './manifest';
import { defaultInstance, host, normalizeInstance, tokenPage, type ForgeKind } from '../forges';

export interface HookLink {
  url: string | null;
  /** Values for the `{…}` of the link's label. */
  args?: Record<string, string>;
}

type Values = Record<string, string | boolean>;

/** Links worked out from the values of the form (`link.hook` in a manifest). */
export const LINK_HOOKS: Record<string, (v: Values) => HookLink> = {
  /** Where to make a read-only token on the forge picked in the form. */
  'forge.token': (v) => {
    const kind = v.kind as ForgeKind;
    const instance = String(v.instance ?? '');
    return {
      url: tokenPage(kind, instance),
      args: { host: host(normalizeInstance(instance || defaultInstance(kind))) },
    };
  },
};

/** Transforms for `submit.body` (`field|transform`). */
export const TRANSFORMS: Record<string, (v: string) => string> = {
  trim: (v) => v.trim(),
  instance: normalizeInstance,
};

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
    out[key] = typeof v === 'boolean' ? v : transform ? TRANSFORMS[transform](String(v ?? '')) : String(v ?? '');
  }
  for (const o of submit?.override ?? [])
    if (o.when.in.includes(String(values[o.when.field] ?? ''))) Object.assign(out, o.body);
  return out;
}

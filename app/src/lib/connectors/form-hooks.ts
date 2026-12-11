/**
 * What a manifest form cannot say with data alone, by name: a link worked out from what is typed,
 * and the transforms applied to a value before it is sent.
 */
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

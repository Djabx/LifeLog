import type { ConnectorApp } from '@app/lib/connectors/registry';
import {
  defaultInstance,
  FORGE_ICONS,
  host,
  normalizeInstance,
  readCommitSource,
  shortSha,
  tokenPage,
  type ForgeKind,
} from './forges';

const KINDS = new Set<string>(['github', 'gitlab', 'forgejo']);

const app: ConnectorApp = {
  eventSource: {
    /** A commit names its account (`forge`); the label is the host (or the kind's name on the usual instances) and the login. */
    read(raw, ctx) {
      let s: Record<string, unknown> | null;
      try {
        s = JSON.parse(raw ?? '');
      } catch {
        return null;
      }
      if (!s || typeof s !== 'object' || typeof s.forge !== 'string') return null;
      const kind = typeof s.kind === 'string' && KINDS.has(s.kind) ? (s.kind as ForgeKind) : null;
      const label = (k: ForgeKind) => ctx?.text(`forge.kind.${k}`) ?? k;
      const h = typeof s.host === 'string' ? s.host : '';
      const where = kind
        ? h === host(kind === 'github' ? 'github.com' : kind === 'gitlab' ? 'gitlab.com' : '')
          ? label(kind)
          : h || label(kind)
        : '';
      const login = typeof s.login === 'string' ? s.login : '';
      return {
        key: `forge:${s.forge}`,
        name: [where, login].filter(Boolean).join(' · '),
        icon: kind ? FORGE_ICONS[kind] : '🧑‍💻',
        perSource: true,
      };
    },
    /** A commit says where it is: its id, its repository (with the instance it was read from) and a link. */
    provenance(raw, ctx) {
      const c = readCommitSource(raw);
      if (!c) return null;
      return {
        line: ctx.text('forge.from', {
          sha: shortSha(c.sha),
          repo: c.host ? `${c.host}/${c.repo}` : c.repo,
        }),
        url: c.url,
        urlLabel: ctx.text('forge.open'),
      };
    },
  },
  linkHooks: {
    /** Where to make a read-only token on the forge picked in the form. */
    'forge.token': (v) => {
      const kind = v.kind as ForgeKind;
      const instance = String(v.instance ?? '');
      return {
        url: tokenPage(kind, instance),
        args: {
          host: host(normalizeInstance(instance || defaultInstance(kind))),
        },
      };
    },
  },
  transforms: { instance: normalizeInstance },
};
export default app;

/** The id and `event.source` fixtures of every connector (`connectors/<id>/fixtures.json`), replayed by the app and server tests. */
interface Own {
  cases: { name: string; args: Record<string, unknown>; expected: string }[];
  sources: { source: unknown }[];
}

const files = import.meta.glob<Own>('../../../../connectors/*/fixtures.json', { eager: true, import: 'default' });

const own = Object.entries(files).map(([path, f]) => ({ connector: path.split('/').slice(-2)[0], ...f }));

export const fixtures = {
  cases: own.flatMap((o) => o.cases.map((c) => ({ connector: o.connector, ...c }))),
  sources: own.flatMap((o) => o.sources.map((s) => ({ connector: o.connector, ...s }))),
};

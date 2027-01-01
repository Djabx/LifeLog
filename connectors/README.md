# Connectors (shared files)

One directory per connector (`connectors/<id>/`), read by the app (through `import.meta.glob`) and by the
server (`server/build.rs`); the Nix builds of both include this directory. How to add a connector: see
[docs/CONNECTORS.md](../docs/CONNECTORS.md).

- `<id>/manifest.json` describes a source of entries: who it is, where it runs, how its entries are named, how to
  recognise them in `event.source`, how it is deduplicated. `app/src/lib/connectors/manifest.ts` types and reads
  them, `server/src/manifest.rs` embeds them.
- `manifest.schema.json` is their JSON Schema: every manifest points at it with `$schema` (editors complete
  and check the file) and `connectors.test.ts` validates all of them (CI step "Check the connector manifests"). Besides the schema (a tag needs an origin, every stream a group, icon and name), the test checks the tag is the connector's id, that each stream's group is the origin's text and that every key exists in both languages. Keep it in step with `manifest.ts`.
- `units.json` is the one table of units (code, other names, family, factor, whether values add up), read by
  `app/src/lib/domain/units.ts` and `server/src/units.rs` ([ADR 0097](../docs/adr/0097-one-table-of-units.md)).
- `<id>/fixtures.json` holds entry ids and `source` samples that the app tests (`connectors.test.ts`) and the
  server tests (`server/tests/connectors.rs`) both replay: change a recipe in one language and the other
  side's test fails.
- `<id>/i18n/{fr,en}.json` are the connector's strings, `<id>/server/` its Rust code and tests.

# Connectors (shared files)

This directory is shared by the app and the server (the app reads it through the link
`app/src/lib/connectors/{manifests,fixtures,manifest.schema.json}`, the server through
`server/src/manifests`; the Nix builds of both include it). How to add a connector: see
[docs/CONNECTORS.md](../docs/CONNECTORS.md).

- `manifests/<id>.json` describes each source of entries: who it is, where it runs, how its entries are
  named, how to recognise them in `event.source`, how it is deduplicated. `app/src/lib/connectors/manifest.ts`
  types and reads them, `server/src/manifest.rs` embeds them.
- `manifest.schema.json` is their JSON Schema: every manifest points at it with `$schema` (editors complete
  and check the file) and `connectors.test.ts` validates all of them. Keep it in step with `manifest.ts`.
- `fixtures/ids.json` holds entry ids and `source` samples that the app tests (`connectors.test.ts`) and the
  server tests (`server/tests/connectors.rs`) both replay: change a recipe in one language and the other
  side's test fails.

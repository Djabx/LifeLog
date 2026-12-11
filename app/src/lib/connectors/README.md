# Connectors

`manifests/<id>.json` describes each source of entries (who it is, where it runs, how its entries are
named, how to recognise them in `event.source`); `manifest.ts` types and reads them.
`fixtures/ids.json` holds entry ids and `source` samples that the app tests (`connectors.test.ts`) and
the server tests (`server/tests/connectors.rs`) both replay: change a recipe in one language and the
other side's test fails.

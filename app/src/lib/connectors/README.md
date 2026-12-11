# Connectors

`manifests/<id>.json` describes each source of entries (who it is, where it runs, how its entries are
named, how to recognise them in `event.source`); `manifest.ts` types and reads them.
`fixtures/ids.json` holds entry ids and `source` samples that the app tests (`connectors.test.ts`) and
the server tests (`server/tests/connectors.rs`) both replay: change a recipe in one language and the
other side's test fails.

The server embeds a copy of the manifests (`server/src/manifests/`, read by `server/src/manifest.rs`
to recognise an entry's source and to deduplicate): the Nix build of the server only sees `server/`.
After changing a manifest, copy it there (`cp app/src/lib/connectors/manifests/*.json server/src/manifests/`);
a server test fails when the two differ.

`manifest.schema.json` is the JSON Schema of a manifest: every manifest points at it with `$schema`
(editors then complete and check the file), and `connectors.test.ts` validates all of them against it.
Keep it in step with the types in `manifest.ts`.

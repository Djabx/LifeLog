# Adding a connector

A connector brings events from somewhere else into a tile. This page is the checklist; the
code is the reference. Everything is described once, in
a manifest, and read by both sides (app: TypeScript, server: Rust).

## Kinds

| Kind | Example | Runs | How |
| --- | --- | --- | --- |
| live | Lichess, forges, Steam, Garmin, calendars | server (and browser when standalone) | read on a schedule, one account at a time per service or host, up to four at once |
| import | GPX/FIT (browser), Apple Health and Strava export (server) | browser or server | a file, read once; ids make it idempotent |

Outgoing webhooks and inbound webhooks are not connectors (yet).

## One directory per connector

Everything of a connector lives in `connectors/<id>/`; the app and the server find it by itself (`import.meta.glob`
in the app, `server/build.rs` in the server), so adding a connector is adding a directory:

```
connectors/steam/
  manifest.json      what it is (both sides read it)
  fixtures.json      event ids and `source` samples (app and server tests replay them)
  i18n/{fr,en}.json  its strings: keys `steam.*` and `serr.steam.*`
  server/mod.rs      its server code: the module `crate::steam` (`server/tests/` holds its tests)
  app/               its own app code, screens and tests, when the generic ones are not enough
                     (import the app with `@app/...`, e.g. `@app/lib/state.svelte`; `lichess` is the example)
```

Only what is shared stays outside: `connectors/manifest.schema.json`, and the generic code (`accounts.rs`,
`connector.rs`, the `Connector*` components) and the helpers every connector may use (`server/src/secret.rs` seals
tokens, `server/src/net.rs` checks that an address is not a private one: the typed address and every redirect hop are checked, and the connector client resolves names itself and connects only to public addresses, ADR 0013). The core names no connector (ADR 0006).
Three things remain by hand, each pointed at by a failing test: the id in `CONNECTOR_IDS` (`i18n/fr.ts`, so `t()`
knows the namespace), for server tests a `[[test]]` entry in `server/Cargo.toml`, and, for a connector
with its own screens, a `connectors/<id>/app/index.ts` that default-exports a `ConnectorApp`
(`app/src/lib/connectors/registry.ts`): the core finds it by itself and never imports a connector. It can declare:

- `fileImport`: which files picked in Settings are its own (`claims`), the screen that imports them, the message when
  there is no server;
- `eventSource`: how it reads `event.source` (origin key, name and icon, optional banner, whether it owns the dates; the forge reads its accounts' labels this way), and optionally `provenance` (a line, with a link, saying where the entry comes from: a commit's id and repository; the entry dialog shows it). Its strings are asked through `ctx.text(key, args)`, so the core never names the connector's keys;
- `linkHooks` and `transforms`: the named links (`link.hook`) and body transforms (`field|transform`) that its manifest's form asks for (the forge's token page and its instance address); the core only finds them by name;
- any module made for one connector (the forge's kinds, icons and token pages: `connectors/forge/app/forges.ts`) lives in its own `app/` directory. `connectors.test.ts` fails when the core imports a module named after a connector or asks for a string key that starts with its id (`forge.`), apart from a short list of exceptions that may only shrink;
- `sourcePanel`: a panel under its source button in the tile form (a calendar file);
- `soloAccount`: an account read by the device itself, without a server (Lichess);
- `eventId`: how it names an event, as the manifest and the server do.

An import that writes events in the browser database lives in `connectors/<id>/app/import.ts`, which exports
`importItems(store, …)`; the store runs it with `Store.importFrom('<id>', …)`. That file runs in the database worker:
it must not import a Svelte component.

A connector that keeps import rules in the meta table also exports, from the same file, `mergeMeta` (the meta keys it
rewrites, which an undo of a merge restores) and `onMerge(store, targetId, mapping)`, called when tiles are merged into
`targetId`; `mapping` is keyed by the id of a merged tile and says, for each of its field ids, the target field it
became (or `null`).

## Steps

1. **Manifest** `connectors/<id>/manifest.json` (copy a close one; the editor checks it against
   `manifest.schema.json`):
   - `kinds`, `live`/`import` (where it runs), `auth`, `mode` (`append` adds, `reconcile` follows the source,
     `import` reads a file once), `schedule` (interval, overlap) for a live one;
   - `ids`: how an event's id is derived (namespace + parts, hashed: the same recipe in TS and Rust);
   - `source.match`: the rule that recognises the connector's `event.source` JSON (`has`, `any`, `absent`,
     `in`, `equals`, `differs`; only text values count);
   - `source.per` (optional): the fields of that JSON that tell the connector's sources apart (an account,
     a calendar), the first one present counts. The statistics' origin filter and the home search group entries
     by connector and this value (`originGroup`, `originGroupSql`);
   - `tag`, `icon`, `origin` (i18n key of the default name), `tile_button`;
   - `diagnostics` (optional): the lists the reader reports for the account's diagnostic panel (🩺 on the account row): each `{key, title, tone}` (`title` an i18n key, `tone` error, warn or info). The panel always shows the last readings of any account connector (when, how long, entries added, the error); the lists come from the reader calling `accounts::report("<key>", items)` with items `{label, sub?, status?}` (text only, never a secret; 50 kept, the real total shown). A key the manifest does not declare would never be shown: `every_reported_list_is_in_the_manifest` (`server/tests/connectors.rs`) fails on it, and on a declared key no reader reports.
   - `account_detail` (optional): the key of an account setting that tells accounts of the connector apart (a forge's `instance`). Its value goes, without the scheme and linked, under the account's name in Settings, and after the name of the tiles made from its streams (« Commits · framagit.org »), and next to each link in a tile's External data. The commit entry dialog also shows the host of the repository;
   - `types` (optional): the kinds of things an import brings (Strava: run, ride, swim...), each `{key, icon, match}` where `match` lists the labels the service uses for it in every language it exports. When an import makes a tile for a type, the tile gets that icon (`iconForType` in `lib/connectors/manifest.ts`: label compared ignoring case, accents and spacing); an unknown label gets the connector's `icon`. The connector's own `icon` is the source's badge, so keep it the service's brand, not an activity;
   - `streams`: what the source reads, one stream per kind of events (`key`, `name`, `icon`, `group`, `fields`, `display`, `span` when its events are periods, and the link `settings` that feed it, which are keys of the `settings` form). The tile is made from it, both when a stream is ticked in the source's settings and when a source is linked from a tile (the stream is picked, the settings it fixes are not asked again). A connector with one stream needs no `settings`. The `unit` of a field is a code of `connectors/units.json` (a test checks it).
   - `dedupe: { group, rank }` to merge with other connectors that see the same thing (same `group`, the
     higher `rank` is the main event, the other is linked to it as the same fact
     (`event.same_as`) and its measures complete the main one). The server finds the candidates from the
     manifests alone (the `has` keys of `source.match`, `manifest::deduped`): a new connector in a group is
     deduplicated without any code;
   - `form`: the account form, drawn by `ConnectorForm.svelte`. Fields: `text`, `secret`, `checkbox`, `choice`
     (buttons; an option can `set` other values, like a default instance) and `note` (text, or a warning banner).
     Rules: `required`, `needs` (a checkbox that wants a secret), `at_least_one`, `show_when` (only for given
     values of a choice) and `variants` (a different label, help, link or `required` for given values of a
     choice). A link is a fixed `url` or a named `hook` (the connector's `linkHooks`, found by `app/src/lib/connectors/form-hooks.ts`). With `submit`
     (path, body as `field` or `field|transform`, `override` for values a choice fixes, busy text, fields to clear) the form creates the account with
     one request: `AccountForm.svelte` does it.
     The server keeps only the fields shown for the choice made (`show_when`), so a value that a choice fixes
     for a hidden field (iCloud's CalDAV server) must be set by the connector's own `check`, not by `override`. Texts are i18n keys, add them in
     `connectors/<id>/i18n/{fr,en}.json`.
   - `settings`: same shape as `form`, for what can be chosen for each thing the connector reads (a linked
     calendar: past events, title filter). The server checks what it receives against these fields
     (`manifest::clean_settings`) and keeps it as JSON, so a new setting is one more field here, no route or
     migration. Without `submit.body`, every field goes under its own key. It is shown when adding it and to change it later, with `submit.method`
     `PATCH` and `{id}` in `submit.path`.
2. **Order and exclusions** in the manifest: `priority` (smaller first) settles a source that matches several
   connectors and orders the source buttons; `excludes` lists the connectors that cannot feed the same tile (the
   forge and the calendar exclude each other: linking answers `<other>.tile_follows`, merging tiles leaves the
   excluded links on the trashed tile). Both sides read them; nothing else registers the id.
3. **Event ids and fixtures**: add cases to `connectors/<id>/fixtures.json` (inputs → expected id, sample
   `source` JSON). The app and server tests replay them.
4a. **Server, live connector with accounts** (`steam` is the example): when the connector is only a key or a
   login plus a list of things to read, the manifest's `form` and `settings` are all the storage, routes and
   forms it needs. Implement `accounts::Reader` in `connectors/<id>/server/mod.rs` (`check`: ask the service who the account is; `read`: read it
   into the tiles its links point to, keep what must be remembered in the link's `state`, see "Link state" below;
   `same_account`, when the service can tell: a new key must belong to the same person, [ADR 0071](adr/0071-replace-the-secret-of-an-account.md)); `build.rs` finds the
   `impl Reader for <Type>` and registers it. A round reads one account of the connector at a time; `lane` lets it read up
   to four at once when they share nothing at the service (another host, or limits kept per key), [ADR 0075](adr/0075-a-round-reads-several-accounts-at-once.md). The interval comes from `schedule.interval_min`. Otherwise:
4b. **Server, live connector with its own storage**: implement `connector::Live` (`id`, `interval`, `first_delay`, `accounts`,
   `lane` if needed, `sync`), spawn it in `main.rs` with `connector::run`. In `sync`:
   - take `state.engine.guard(ID, account)` (one reading at a time; `None` → another is running),
   - read, then `state.engine.record(ID, account, ok)` (failing accounts are read every 2nd, 4th, 8th round),
   - write events with `connector::append` (skips what is already there, by id or by the `uid` of its `source`, what is in the trash and what was erased for good),
   - store status with the account: `last_error` through `error::describe`, never a bare string.
   Call `state.engine.forget(ID, account)` when a person asks for a reading or removes the account.
5. **Server, file import**: implement `imports::ImportJob`, take your jobs with `state.imports.of::<YourJob>()`
   (upload → `analyzed` → `run` → status) and write `pub fn import_routes()` in `server/mod.rs`: `build.rs` mounts
   them under `/api/v1/import/<id>`, as for `health` and `strava`. Call `imports::tiles_there` before each batch
   you write, so that the import stops when a tile is merged or deleted meanwhile, and keep the error of a failed job
   with `error::describe`, which the app translates with `lastError` ([ADR 0078](adr/0078-a-file-import-stops-when-its-tile-goes.md)).
6. **Errors**: use coded errors (`error::coded("<id>.<what>", text)`, values in `args`) and add a
   `serr.<code>` text in both languages: the app translates them.
7. **App**: a connector with generic accounts (4a) needs no screen: Settings → External accounts lists its
   accounts (`ConnectorAccounts`), the picker adds one with `AccountForm`, and the tile form draws its
   links with `ConnectorLinks` (from `settings`). Otherwise, if the connector has a form, the account screen uses
   `ConnectorForm` (or `AccountForm` when the manifest has `submit`) with the manifest's `form`; only a screen that
   needs more (a file preview) is written by hand. A connector whose streams come from the service (the calendars of
   a CalDAV account) says `discover: true` and its reader implements `Reader::streams`. Source names and
   icons, tags and the tile-form button come from the manifest.
8. **Tests** (coverage target 80 %): the shared fixtures, the connector's own reading (server tests with a
   fake HTTP server; see `connectors/steam/server/tests/steam.rs`), and, for a connector the server reads or imports, the
   common rules of `server/tests/common/contract.rs` ([ADR 0065](adr/0065-common-rules-tested-on-every-connector.md)): implement `Subject` (start the fake
   service, read it, read it again, give one more thing) and call `contract!(Contract)`. It checks that events say
   where they come from, that reading again changes nothing, that an edited note stays, that trashed and erased events do
   not come back, and that events are recognised after their tile is merged. A connector with accounts also implements
   `Live` and calls `contract!(Contract, live)`: a tile merged at any request of a reading, or settings changed during one, lose nothing. `every_connector_follows_the_common_rules`
   fails when a connector is left out. What the app reads or imports on its own (`browser: true`)
   follows the same rules in the app ([ADR 0066](adr/0066-app-imports-follow-the-common-rules.md)): call `contract` (`app/src/test/contract.ts`) in
   `connectors/<id>/app/contract.test.ts`; a test fails when it is missing.
9. **Docs**: one paragraph in `docs/SPEC.md` (routes, tables, what is read) and, if it is new for users,
   a line in `README.md`.

## Rules to keep

- Standalone mode (GitHub Pages, no server) keeps working: a server-only connector says so in its manifest and
  the app explains it, it does not break.
- App memory does not grow with data: read in batches, write through the store.
- A value goes to the unit of its field: a source can feed a tile made by hand, in miles or hours. Read the units with
  `Db::tile_field_units` and convert with `units::factor`, `units::field_factor` or `units::place` (`unitFactor` and
  `fieldFactor` in the app); never compare a unit with a name of your own ([ADR 0097](adr/0097-one-table-of-units.md)).
- Privacy: "delete for good" really removes rows; a connector never keeps what the person erased.
- Everything in the repository is English; only the UI strings are localized.

## Link state

A link's `state` is a JSON object that a reader writes with `save_connector_link_state` after each reading (a cursor, what it has seen). It is shared with the core, so:

- `epoch` belongs to the core. A reimport (`POST …/links/{link}/reimport`) writes `{epoch: n+1, reset: true}`: what the link brought and was later erased for good may come back, under ids that include the epoch (`event_id_at`, forge and calendar). `save_connector_link_state` keeps the stored `epoch` when the reader's object has none, so a reader writes only its own keys and never loses it; a reader that sets `epoch` itself wins. Read it with `state.get(accounts::EPOCH)`. A connector whose ids do not include the epoch (Lichess, Steam: erased entries never come back) can ignore it.
- `reset: true` says "read the whole history again and rebuild what you brought". A reader that honours it clears it by writing its next state without it. With `"reread": true` in the manifest (ids without an epoch: Garmin), the link offers "Read the history again", its state keeps the reader's cursor beside `reset`, and the reader rebuilds nothing: it passes the events already there to `connector::complete`, which only adds the values they lack ([ADR 0098](adr/0098-reading-a-history-again-completes-the-events.md)).
- Everything else is the reader's. When a change of counting rule must make old links read their history again, store a small number with the state (forge's `rule`) and compare it before using the cursor ([ADR 0038](adr/0038-reread-the-history-when-the-counting-rule-changes.md)). A link whose settings change with `restart` keeps only its `epoch`.

A tile can be merged, and a setting changed, while a reading is going on ([ADR 0069](adr/0069-a-reading-follows-changes-of-its-link.md)). A reader works on the `Link` it was given, so:

- just before it writes events, and between two steps of a long reading, it asks `link_unchanged(link)` and stops when the answer is no;
- `save_connector_link_state(link, …)` writes nothing, and answers `false`, when the link has another tile, other settings or another epoch than the ones read: a cursor is never kept for a link it does not describe;
- the core reads the account again as soon as the reading in progress ends. A round does not wait for that second reading ([ADR 0083](adr/0083-a-round-reads-an-account-once.md)). A merge that leaves events of the connector behind (written since the device last synced) also restarts the link; `Reader::rereads` says `false` for what the service cannot give twice.

Test it with the shape of `a_reader_cannot_lose_the_epoch_of_a_reimport` (`server/tests/connector.rs`).

# Adding a connector

A connector brings entries from somewhere else into a tracker. This page is the checklist; the
code is the reference. Everything is described once, in
a manifest, and read by both sides (app: TypeScript, server: Rust).

## Kinds

| Kind | Example | Runs | How |
| --- | --- | --- | --- |
| live | Lichess, forges, calendars | server (and browser when standalone) | read on a schedule, one account at a time |
| import | Apple Health, GPX/FIT, Strava export | browser or server | a file, read once; ids make it idempotent |

Outgoing webhooks and inbound webhooks are not connectors (yet).

## Steps

1. **Manifest** `connectors/manifests/<id>.json` (copy a close one; the editor checks it against
   `manifest.schema.json`):
   - `kinds`, `live`/`import` (where it runs), `auth`, `mode` (`append` adds, `reconcile` follows the source,
     `import` reads a file once), `schedule` (interval, overlap) for a live one;
   - `ids`: how an entry's id is derived (namespace + parts, hashed: the same recipe in TS and Rust);
   - `source.match`: the rule that recognises the connector's `event.source` JSON (`has`, `any`, `absent`,
     `in`, `equals`, `differs`; only text values count);
   - `tag`, `icon`, `origin` (i18n key of the default name), `tracker_button`;
   - `dedupe: { group, rank }` to merge with other connectors that see the same thing (same `group`, the
     higher `rank` keeps the entry);
   - `form`: the account form (text, secret, checkbox fields, help, link, "needs a secret", "at least one"),
     drawn by `ConnectorForm.svelte`. Texts are i18n keys, add them in `app/src/lib/i18n/{fr,en}.ts`.
2. **Register the id**: add it to `PRIORITY` in `manifest.ts` and in `server/src/manifest.rs` (which also lists
   the embedded files in `FILES`). Tests fail when they differ.
3. **Entry ids and fixtures**: add cases to `connectors/fixtures/ids.json` (inputs → expected id, sample
   `source` JSON). The app and server tests replay them.
4. **Server, live connector**: implement `connector::Live` (`id`, `interval`, `first_delay`, `accounts`,
   `sync`), spawn it in `main.rs` with `connector::run`. In `sync`:
   - take `state.engine.guard(ID, account)` (one reading at a time; `None` → another is running),
   - read, then `state.engine.record(ID, account, ok)` (failing accounts are read every 2nd, 4th, 8th round),
   - write entries with `connector::append` (skips what is in the trash or erased for good),
   - store status with the account: `last_error` through `error::describe`, never a bare string.
   Call `state.engine.forget(ID, account)` when a person asks for a reading or removes the account.
5. **Server, file import**: implement `imports::ImportJob` and keep your jobs in `imports::Jobs<YourJob>`
   (upload → `analyzed` → `run` → status), as `health` and `strava` do.
6. **Errors**: use coded errors (`error::coded("<id>.<what>", text)`, values in `args`) and add a
   `serr.<code>` text in both languages: the app translates them.
7. **App**: if the connector has a form, the account screen uses `ConnectorForm` with the manifest's `form`;
   otherwise write the screen. Source names and icons, tags and the tracker-form button come from the manifest.
8. **Tests** (coverage target 80 %): the shared fixtures, the connector's own reading (server tests with a
   fake HTTP server; see `server/tests/forges.rs`), idempotence (reading twice adds nothing), and that
   trashed/erased entries do not come back.
9. **Docs**: one paragraph in `docs/SPEC.md` (routes, tables, what is read) and, if it is new for users,
   a line in `README.md`.

## Rules to keep

- Standalone mode (GitHub Pages, no server) keeps working: a server-only connector says so in its manifest and
  the app explains it, it does not break.
- App memory does not grow with data: read in batches, write through the store.
- Privacy: "delete for good" really removes rows; a connector never keeps what the person erased.
- Everything in the repository is English; only the UI strings are localized.

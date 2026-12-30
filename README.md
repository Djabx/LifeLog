<p align="center">
  <img src="app/public/icon.svg" alt="" width="104" height="104">
</p>

<h1 align="center">LifeLog</h1>

<p align="center">
  <b>Track what matters.</b><br>
  Your habits, your tiles, your data.
</p>

<p align="center">
  <a href="https://djabx.github.io/LifeLog/"><b>Open the app</b></a> ·
  <a href="#two-ways-to-use-it">Self-host it</a> ·
  <a href="docs/SPEC.md">Read the spec</a>
</p>

<p align="center">
  <a href="https://github.com/Djabx/LifeLog/releases"><img alt="Release" src="https://img.shields.io/github/v/release/Djabx/LifeLog?color=5b3df5"></a>
  <a href="https://github.com/Djabx/LifeLog/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Djabx/LifeLog/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-ffc53d"></a>
</p>

---

LifeLog counts the things that happen in your life, good or bad: a cigarette, a run, a night's sleep, a concert. Log them in one tap, and each tile shows the number that matters to you.

| | Tile | On its tile |
|---|---|---|
| 🚭 | Cigarette | **6 months** without |
| 🏃 | Running | **3 times** this week · 24 km |
| 🛌 | Sleep | **7 h 25** last night |
| 🎸 | Concerts | next one in **12 days** |

It is a progressive web app (PWA): it works offline, installs on your home screen, and keeps your data on your device. A self-hosted server is there if you want to sync several devices.

## Features

- **Tiles** for good habits, bad ones, or neutral measurements, each with an emoji, a colour and a tile size. Templates get you started: cigarette, alcohol, running, water, blood pressure, sleep.
- **One-tap logging** with **+1** from the home screen. Change the time afterwards, add a note or measures.
- **What the tile shows is up to you**: time since last time, how many times, how long, time until the next one, an average, a goal, the last value of a measure.
- **Measures**: several per event (distance and duration, systolic and diastolic…), with UCUM units, or a **0–5 star rating** to score a show after the fact.
- **Periods** with a start and an end (sleep, fasting, work), with a live timer.
- **Planned events** and countdowns, with measures to fill in afterwards.
- **Goals**: at most or at least N per day, week or month.
- **Search** your tiles and your events: find that concert or that ride by a word of its note.
- **Stats**: streaks, records, charts, a calendar heatmap, averages over any period, and milestones reached ("1 year without", "100 times").
- **Month and year overview** across all tiles (📊): totals, comparison with the previous period and highlights, opened only when you want it.
- **A map of your routes**: every run and ride on one heat map, built on the device from the attached traces.
- **External data**: an iCloud or CalDAV calendar, or an `.ics` file, feeds a tile (concerts, shows); so do your commits on GitHub, GitLab and Forgejo/Gitea (server mode).
- **Export and import**: SQLite, JSON and CSV export; SQLite and JSON import, merged without duplicates.
- **Trash** with real, permanent erasure: nothing is kept behind your back.
- **Server mode**: multiple accounts, passkeys and OIDC, automatic sync, API tokens, incoming webhooks (iOS Shortcuts, Home Assistant, `curl`…) and outgoing webhooks (n8n, Home Assistant, Discord, Slack, ntfy).
- **English and French.**

## Principles

1. **Local first.** The app works fully offline, with no account and no server. Your data lives on your device.
2. **Your data belongs to you.** One click exports it to a SQLite file any tool can read, and it imports back without loss.
3. **The server is optional and multi-user.** A self-hosted Rust server backs up and syncs your devices, on PostgreSQL or SQLite. Sign in with a passkey or SSO (OpenID Connect), never a password.
4. **Logging is one gesture.** From the home screen, always.
5. **For you only.** No social feed, no analytics. Third-party services can feed data in, nothing goes out, except the OpenStreetMap background of the route viewer and of the route map if you turn it on (OpenStreetMap then sees the area shown).

## Two ways to use it

| | Solo | Self-hosted |
|---|---|---|
| **Where** | The PWA on [GitHub Pages](https://djabx.github.io/LifeLog/) | Your own LifeLog server, which serves its own PWA |
| **Account** | None | Passkey or SSO, several users per server |
| **Data** | On your device, export a backup now and then | Synced across your devices |
| **Extras** | Calendar from an `.ics` file | Webhooks, API tokens, live calendar links, commits from forges, Steam achievements and playtime, Garmin activities and health data (sleep, steps, weight, resting heart rate) |

Switch from one to the other by exporting and importing your data (Settings → Data).

## Roadmap

Custom milestones per tile, reminders and push notifications, and CSV import. Details in [section 3.2 of the spec](docs/SPEC.md#32-later-not-in-v1) and [section 8](docs/SPEC.md#8-future-integrations).

## Under the hood

```
┌──────────────────────────────┐            ┌──────────────────────────────┐
│  PWA (browser / mobile)      │            │  Rust server (optional)      │
│                              │  HTTPS     │                              │
│  UI  ──►  SQLite (WASM/OPFS) │ ◄────────► │  sync API  ──►  sqlx         │
│            │                 │  push/pull │                 ├─ PostgreSQL│
│            ▼                 │            │                 └─ SQLite    │
│  export .sqlite / JSON / CSV │            │  passkeys, OIDC, webhooks    │
└──────────────────────────────┘            └──────────────────────────────┘
```

- **Client**: Svelte 5 + TypeScript, with a local SQLite database (SQLite WASM persisted in OPFS). The exported file *is* that database.
- **Server**: Rust (axum + sqlx), the same queries on PostgreSQL and SQLite. It serves the PWA on the same origin (no CORS).
- **Stats are computed**, never stored: fix an event's time and every streak and record follows.

The detailed choices and their reasons are in the [spec](docs/SPEC.md#7-technical-choices). The objects of the data model and how they link are in [`docs/MODEL.md`](docs/MODEL.md).

## Self-hosting

### NixOS

```nix
# your machine's flake.nix
inputs.lifelog.url = "github:Djabx/lifelog";

# NixOS configuration
imports = [ inputs.lifelog.nixosModules.default ];

services.lifelog = {
  enable = true;
  publicUrl = "https://lifelog.example.com";
  database.createLocally = true;           # local PostgreSQL; without it, SQLite in /var/lib/lifelog
  auth.passkey.allowRegistration = false;  # passkeys are added from an existing account
  auth.oidc.pocket-id = {
    displayName = "Pocket ID";
    issuer = "https://id.example.com";
    clientId = "lifelog";
    clientSecretFile = config.sops.secrets."lifelog/pocket-id".path;
  };
};

services.caddy.virtualHosts."lifelog.example.com".extraConfig = ''
  reverse_proxy 127.0.0.1:8080
'';
```

For an OIDC provider, the callback URL to register is `https://<server>/auth/oidc/callback`. Every option is described in [`nix/module.nix`](nix/module.nix) and in the [spec](docs/SPEC.md#64-nix).

### Without NixOS

- **Docker**: `nix build .#docker && docker load < result`, then see [`docs/docker-compose.yml`](docs/docker-compose.yml).
- **Binary**: `nix build .#server` gives `result/bin/lifelog-server`, PWA included. Configure it with `LIFELOG_*` variables or a TOML file ([example](docs/lifelog.example.toml)). `lifelog-server --check` validates the configuration. Connectors only reach public addresses; to use a forge or calendar server on your own network, list it in `allow_private_hosts` (`LIFELOG_ALLOW_PRIVATE_HOSTS`, NixOS `services.lifelog.allowPrivateHosts`).

### Recreating the server database

Some releases change the schema in place and say so (a breaking change in the changelog): the old database is then no longer accepted, and the server refuses to start on it. Recreate it:

1. **Export first**: in the app, Settings → Export (the `.zip` or JSON file keeps your tiles and events). Stop the server.
2. **Remove the database.**
   - NixOS with `database.createLocally = true`: `sudo systemctl stop lifelog && sudo -u postgres dropdb lifelog && sudo -u postgres createdb -O lifelog lifelog`.
   - SQLite (the NixOS default, Docker): delete `lifelog.db` (`/var/lib/lifelog/` or the mounted `/data`), with its `-wal` and `-shm` files. The secret key file next to it can go too: accounts are added again anyway.
   - Another PostgreSQL: drop and recreate the database named in `LIFELOG_DATABASE_URL`.
3. **Start the server**: it creates the tables itself. `lifelog-server --check` validates the result.
4. **Sign up again** (passkey or OIDC; allow registration for that first sign-in), then import your export in Settings, or sync from a device that still holds the data.
5. **Add the external accounts again** (Settings → Account → External accounts): forges, calendars, Steam, Lichess, Garmin. They are read again, and what you erased for good stays erased only if you import the export.

### Solo mode on GitHub Pages

The `.github/workflows/pages.yml` workflow publishes the PWA on every push to `main`. Once, in the GitHub repository: **Settings → Pages → Build and deployment → Source: GitHub Actions**.

## Webhooks

In the app connected to the server, open a tile's settings and create a webhook. The URL is shown only once, with `curl` examples that name the tile's measures.

```sh
curl -X POST https://lifelog.example.com/hooks/lt_…                          # one event, now
curl -X POST https://lifelog.example.com/hooks -H "Authorization: Bearer lt_…" \
     -H "Content-Type: application/json" \
     -d '{"measures": {"Distance": 10.2, "Duration": 52}, "note": "Easy run"}'
```

For tiles that record periods (sleep, fasting), `action` starts or ends one in two calls. It goes in the JSON body or, for tools that can only send an empty POST, in the query string. `start` creates a period without an end, `stop` ends the running one (200, with an optional `ended_at`, `note` and `measures`), and `toggle` does whichever fits, for a single button. Starting while a period runs, or stopping when none does, answers 409. Without `action`, nothing changes: send `occurred_at` and `ended_at` to record a whole period at once.

```sh
curl -X POST "https://lifelog.example.com/hooks/lt_…?action=start"            # bedtime
curl -X POST "https://lifelog.example.com/hooks/lt_…?action=stop"             # wake up
curl -X POST https://lifelog.example.com/hooks/lt_… -H "Content-Type: application/json" \
     -d '{"occurred_at": "2026-11-27T22:30:00+01:00", "ended_at": "2026-11-28T06:45:00+01:00"}'
```

### Outgoing webhooks

A tile's settings (✏️ → Webhooks → Send) also list addresses the server calls on each event: new, edited or deleted, and the start and end of a period. Pick the moments, and whether the note goes along; the form shows an example of what will be sent, with the tile's measures.

- **Signed JSON** (n8n, Home Assistant, Node-RED, your code), signed per [Standard Webhooks](https://www.standardwebhooks.com/) with the `whsec_…` secret shown once:

  ```json
  { "type": "event.created", "timestamp": "2026-11-30T17:05:02.120Z",
    "data": { "tile": { "id": "…", "name": "Course", "icon": "🏃" },
              "event": { "id": "…", "occurred_at": "2026-11-30T17:05:00.000Z", "ended_at": null, "tz_offset": 60,
                         "measures": [{ "name": "Distance", "unit": "km", "value": 10.2 }] } } }
  ```

  Check it with any Standard Webhooks library, or by hand: `base64(HMAC-SHA256(base64decode(secret without "whsec_"), "{webhook-id}.{webhook-timestamp}.{body}"))` equals what follows `v1,` in `webhook-signature`.
- **Discord**, **Slack / Mattermost**, **ntfy**: a readable message, "🏃 Course · nouvelle saisie · 30/11 18:05".

A call that fails is tried again for about a day (1 min, 5 min, 30 min, 2 h, 12 h, 12 h), then the webhook turns off until you turn it back on. Addresses on the local network are allowed; set `webhooks.local_targets = false` on a server shared with people you don't trust.

## Commits from forges

Add your forge accounts once, under Settings → Account → External accounts: GitHub, GitLab or Forgejo/Gitea, on any instance. Then a tile's settings (✏️ → External data → Commits) pick the accounts that feed it. Each commit you author on the default branch of your repositories becomes an event, with the note `repository : commit title`.

- Give a **read-only token**: a fine-grained GitHub token (repository access *All repositories* or selected ones, not *Public repositories*) with the repository permission *Contents: Read-only* (and the account permission *Email addresses: Read-only* to find your addresses), a GitLab token with `read_api`, or a Forgejo token with `read:repository` and `read:user`. It is encrypted with the server key and never sent back to the app. One account can feed several tiles.
- On GitHub, your commits to **public repositories you are not a member of** (a pull request merged into nixpkgs, a fork) are found by GitHub's commit search on your login; private repositories you do not belong to, branches other than the default one and commits GitHub cannot attribute to your account are not. The search is spaced out (30 requests a minute) and a period with more than 1000 results is cut in two. The first search goes back through your whole history (or down to the start date of the link) in steps of a few minutes per reading, newest first, so an old account fills in over the first hours.
- Only your commits count: those whose author address is one of yours, or, when you typed no address, those the forge attributes to your account (GitHub and Forgejo give the account of each commit, so a commit made with an address the token cannot list still counts), or signed with your profile name (GitLab does not name the account of a commit: whatever address one of your identities uses, the name is the same, so a namesake would count too; type your addresses in the link to count only them); each tile picks the addresses, and where its history starts (all of it, a date, or now). The account line shows what the last reading saw ("commits of yours this time", the period since the previous reading, with two days of overlap) and the total on the tile. The server reads every 30 minutes, or on demand; a link whose reading fails is read every 2nd, 4th, then 8th round at most until one works, or at once when you ask.
- A commit present on two forges (a mirror) counts once, and a commit event you trash or delete for good is not brought back.
- Each source (a forge account, a calendar) can have its own **name and icon** (🎨 *Name and icon*): they show on its events in the journal, in the event's dialog and in the statistics filter. They are kept on the server and cached on the device.
- **♻️ Purge and reimport** reads a source's whole history again: its events in the tile are put back as freshly imported (what you changed in them is lost, the trashed ones come back) and the ones that no longer match (another address list, a deleted calendar event) are erased for good. What you typed by hand stays. The server also forgets the events you had erased for good (or that left the trash after 30 days), which it otherwise remembers so that they never come back: the source card says how many, and a reimport brings them back.
- A tile takes one kind of external data (a calendar, or commits). Linking one turns off typing by hand (the +1 button); turn it back on in the same place to also note what the source does not know.

## Development

Each connector lives in its own directory of `connectors/` (manifest, strings, server and app code, tests); the app reads them with `import.meta.glob` and the server with `build.rs`. Only the JSON Schema is linked from `app/`: on Windows, enable symlinks (`git config core.symlinks true`, Developer Mode) before cloning.

```sh
nix develop                     # Rust, Node.js, pnpm, SQLite, PostgreSQL

cd app && pnpm install
pnpm format                     # prettier on the app, configs and workflows (CI runs pnpm format:check)
nix fmt                         # nixfmt on flake.nix and nix/ (checked by nix flake check)
pnpm dev                        # PWA on http://localhost:5173 (proxies /api, /auth and /hooks to :8080)
pnpm test && pnpm check
pnpm coverage                   # tests + coverage (HTML report in app/coverage/)

cd server
cargo run                       # server on http://localhost:8080, local SQLite database
cargo test                      # LIFELOG_TEST_PG=postgres://… to also test PostgreSQL where both are compared
LIFELOG_TEST_DB=pg cargo test   # every test on PostgreSQL (each on a new lifelog_t_… database; the role needs CREATEDB)
cargo llvm-cov --ignore-filename-regex 'main\.rs'   # tests + coverage

nix build .#server              # server + PWA
nix build .#app-solo            # PWA for GitHub Pages
nix flake check                 # build and test everything
```

- Every new feature or fix ships with its tests, in the same PR. CI fails if coverage drops below 80%: lines, statements, functions and branches for the app, lines for the server.
- CI pulls the PostgreSQL service image from `mirror.gcr.io` rather than Docker Hub, whose anonymous pull limit made shared runners fail with `429 Too Many Requests` ([ADR 0033](docs/adr/0033-ci-images-from-the-google-mirror.md)). Any new container image in a workflow should do the same.
- Screen tests run in jsdom with Testing Library, on a real in-memory SQLite database in place of the worker (`app/src/test/`), and a fake LifeLog server behind `fetch`. On the server side, `server/tests/` has a software passkey, a fake OIDC provider and fake HTTPS calendar servers.
- Rust is pinned in `server/rust-toolchain.toml` to the version of the flake's nixpkgs (run `rustup toolchain install` in `server/` once); bump both together.
- Errors thrown by the app's data layer are coded (`coded('err.…')` in `app/src/lib/errors.ts`) and said in the screen's language; server errors carry a `code` the app translates (`serr.…`).
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat(app): …`, `fix(server): …`, `build(nix): …`). Code, docs and commits are written in English; the app itself speaks English and French.
- Claude Code settings shared by the project live in `.claude/` ([ADR 0052](docs/adr/0052-claude-code-settings-hooks-and-skills.md)): `settings.json` (allowed, asked and denied commands; personal overrides go to the ignored `settings.local.json`; the allowed test and build commands run the code of the checked-out branch, so read the diff of an outside branch first, [ADR 0058](docs/adr/0058-claude-code-permissions-without-free-options.md)), and a `PostToolUse` hook (`.claude/hooks/format.sh`) that formats each file Claude edits with the same prettier/rustfmt setup as CI and regenerates `docs/MODEL.md` and `docs/sync-columns.json` after a migration edit (needs `pnpm install` in `app/` for prettier); and three skills in `.claude/skills/` (`open-pr`, `new-adr`, `change-model`) that hold the steps of those tasks.
- npm, Cargo, Nix and GitHub Actions dependencies are kept up to date by [Renovate](renovate.json), which proposes versions published at least 3 days ago. Two exceptions: fixes of known vulnerabilities do not wait, and the delay does not apply to the weekly lock file maintenance, so its pull request is never merged automatically (read the lock file diff before merging it). GitHub Actions are pinned by commit SHA (with the tag in a comment) and Renovate keeps the SHAs current. A weekly job (and any change of a lock file) runs `cargo audit` and `pnpm audit --prod` ([audit.yml](.github/workflows/audit.yml)); advisories we accept are listed with their reason in `server/.cargo/audit.toml`.

## Releases

Versions are managed by [release-please](https://github.com/googleapis/release-please) from the commit messages: on every merge to `main`, a "release" PR updates itself with the next version and the [CHANGELOG](CHANGELOG.md).

- `fix` → patch (0.1.0 → 0.1.1); `feat` → minor (0.1.0 → 0.2.0); `!` or `BREAKING CHANGE` → minor while in 0.x, major afterwards.
- `docs`, `ci`, `build`, `chore`, `refactor` and `test` commits don't appear in the CHANGELOG and don't trigger a release. Renovate follows the same rule: updates of runtime dependencies (npm `dependencies`, Cargo `dependencies`) are `fix(deps):` commits and security fixes are `fix(security):` commits, so a patch release is proposed; dev dependencies, Nix, GitHub Actions and lock file maintenance stay `chore(deps):` and ship with the next release ([ADR 0022](docs/adr/0022-renovate-commit-types-for-releases.md)).
- Running the *Release* workflow by hand (Actions → Release → Run workflow) only re-evaluates the commits: if none is `feat`/`fix`/`perf`/`revert` since the last tag, it logs « No user facing commits found » and opens nothing (the run is green). To force a release, merge a `fix:` commit that says what ships.
- Merging the release PR creates the `vX.Y.Z` tag and the GitHub release, and writes the version into `app/package.json`, `app/src/lib/db/store.ts`, `server/Cargo.toml` and `server/Cargo.lock`. Nix reads the version from those files.

## Repository layout

```
app/       PWA (Svelte, TypeScript)
server/    Sync server (Rust)
nix/       Packages, Docker image and NixOS module
docs/      Specification, configuration examples, audit process
docs/adr/  Architecture decision records (what, why, how)
audit/     Living audit findings (UX, security, architecture, process)
flake.nix  Nix entry point
```

## License

[MIT](LICENSE).

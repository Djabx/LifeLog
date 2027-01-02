# Architecture decision records (ADR)

An ADR traces a design choice that shapes the project: a short file that says what we do, why, and how. Write it **before** the code, in the PR that starts the work (or in a PR of its own for a large topic); it may share the commit of the code it describes. Then keep it up to date until the work is done.

## When to write one

When the choice is structuring: later work will have to follow it, or undoing it would be costly. For example:

- the data model, the sync, the storage, the export format;
- the contract of the connectors, a new connector, a new kind of dependency;
- security, privacy, deployment;
- a rule that the whole app or every contributor follows;
- the replacement of an earlier ADR.

A screen, a fix, a wording or a setting needs none, whether it comes from a request or from a finding of `audit/*.md`. Its reason still stays in the repository: in the body of the commit, and in the row of the finding if there is one. Pull requests are not copied to the mirrors of the repository, so no decision may be written only there.

When unsure, ask: "would someone need to know this before designing something else?" ADRs written before this rule stay as they are.

## Rules

- File name: `NNNN-short-title.md`, numbered in order (copy `0000-template.md`), in English.
- Status: `proposed` → `accepted` (Alex agrees) → `implemented` (link the PRs) → optionally `superseded by NNNN` or `rejected`. Update the status in the PR that changes it.
- An accepted ADR is not rewritten afterwards: if the decision changes, add a new ADR that supersedes it. Progress notes and the implementation checklist may be edited.
- Take the next number after `git fetch` and a look at `docs/adr/`; if another PR took it meanwhile, the PR that merges second renumbers (and fixes the references).
- Add the ADR to the index below in the same PR, with the same status as in the file. CI runs `docs/check-adr.sh` (duplicate numbers, missing index rows, status mismatch).
- Keep the documentation (`README.md`, `docs/SPEC.md`, `docs/MODEL.md`, `docs/CONNECTORS.md`) in line with what is implemented, as usual.

## Index

| ADR | Title | Status |
| --- | --- | --- |
| [0001](0001-sync-keeps-unknown-columns.md) | Sync keeps the columns a writer does not know | implemented |
| [0002](0002-memory-bounded-sync-and-tile-screens.md) | Push in pages, fold only what is in hand, tile screens from day totals | implemented |
| [0003](0003-one-list-of-synced-columns.md) | One list of synced columns, checked on both sides | implemented |
| [0004](0004-dedupe-and-origins-from-manifests.md) | Deduplication and origin groups read from the manifests | implemented |
| [0005](0005-every-server-test-on-postgresql.md) | Every server test also runs on PostgreSQL | implemented |
| [0006](0006-core-knows-no-connector.md) | The core names no connector | implemented |
| [0007](0007-one-derived-sql-file.md) | One file for the readable export layer | implemented |
| [0008](0008-store-and-screens-in-parts.md) | The local store and the largest screens in parts | implemented |
| [0009](0009-migrations-from-file-names.md) | Migrations found from their file names, run whole, with a checksum | implemented |
| [0010](0010-english-outside-the-ui-and-a-pinned-rust.md) | English outside the UI, coded app errors, a pinned Rust | implemented |
| [0011](0011-steam-errors-name-their-cause.md) | Steam errors name their cause and one bad game never fails the account | implemented |
| [0012](0012-in-app-confirmation-dialog.md) | An in-app confirmation dialog instead of the browser's `confirm()` | implemented |
| [0013](0013-connector-requests-reach-only-public-addresses.md) | Connector requests only reach public addresses | implemented |
| [0014](0014-oidc-sign-in-tied-to-its-browser.md) | An OIDC sign-in is tied to the browser that started it | implemented |
| [0015](0015-untrusted-sqlite-import.md) | An imported SQLite file is untrusted | implemented |
| [0016](0016-security-headers.md) | The server sets the security headers | implemented |
| [0017](0017-limits-on-unknown-callers.md) | Limits on callers that are not signed in | implemented |
| [0018](0018-pin-github-actions.md) | GitHub Actions are pinned by commit and run with a read-only token | implemented |
| [0019](0019-oidc-errors-as-codes.md) | A failed OIDC sign-in comes back as a code, not a message | implemented |
| [0020](0020-nixos-unit-hardening.md) | More hardening for the NixOS unit | implemented |
| [0021](0021-dependency-audit-in-ci.md) | Dependency vulnerability scan in CI | implemented |
| [0022](0022-renovate-commit-types-for-releases.md) | Renovate commit types decide when a release is proposed | implemented |
| [0023](0023-allow-private-hosts-for-connectors.md) | The administrator can allow private hosts for connectors | implemented |
| [0024](0024-forge-rate-limit-retry.md) | A forge's "429 too many requests" is waited for | implemented |
| [0025](0025-star-rating-measure.md) | A star rating is a measure in the unit ★ | implemented |
| [0026](0026-steam-denied-says-what-and-why.md) | A denied Steam request says its HTTP code, Steam's words and what to check | implemented |
| [0027](0027-forge-commits-by-login.md) | A forge commit counts when the forge attributes it to the account | implemented |
| [0028](0028-journal-source-filter-and-tile-sources.md) | Source filter in the journal, accounts named in a tile's external data | implemented |
| [0029](0029-github-commit-search.md) | Commits to other repositories, read with GitHub's commit search | implemented |
| [0030](0030-order-of-the-tag-chips.md) | The order of the tag chips is a synced table | implemented |
| [0031](0031-tags-are-defined-in-settings.md) | Tags are defined in Settings and only picked elsewhere | implemented |
| [0032](0032-steam-private-game-stats.md) | A Steam game whose stats are private is left aside, not an error | implemented |
| [0033](0033-ci-images-from-the-google-mirror.md) | CI pulls its container images from Google's Docker Hub mirror | implemented |
| [0034](0034-github-search-reads-the-whole-history.md) | GitHub's commit search reads the whole history, in steps | implemented |
| [0035](0035-forge-commits-count-by-author-name.md) | A forge commit also counts when it carries the account's name | implemented |
| [0036](0036-last-connector-names-leave-the-app-core.md) | The last connector names leave the app core | implemented |
| [0037](0037-connector-diagnostics-panel.md) | A diagnostic panel for connector accounts | implemented |
| [0038](0038-reread-the-history-when-the-counting-rule-changes.md) | A link reads its whole history again when the counting rule changes | implemented |
| [0039](0039-forge-diagnostics.md) | Every live connector fills the diagnostic panel: forges, calendars, Lichess | implemented |
| [0040](0040-source-row-buttons-and-status.md) | Source rows: aligned buttons, status behind the diagnostic panel, pressed buttons | implemented |
| [0041](0041-settings-travel-in-exports.md) | User settings travel in exports | implemented |
| [0042](0042-link-state-keeps-the-epoch.md) | A reader cannot lose the epoch of a reimport | implemented |
| [0043](0043-reported-lists-match-the-manifests.md) | Reported diagnostic lists are checked against the manifests | implemented |
| [0044](0044-one-list-of-synced-tables.md) | One list of synced tables | implemented |
| [0045](0045-the-forge-leaves-the-app-core.md) | The forge leaves the app core | implemented |
| [0046](0046-adr-numbers-and-index-are-checked.md) | ADR numbers and the ADR index are checked by CI | implemented |
| [0047](0047-tell-forge-accounts-apart.md) | Tell accounts of one connector apart by their instance | implemented |
| [0048](0048-steam-lone-broken-game-is-not-an-outage.md) | A lone broken Steam game is not an outage, and `steam.http` names its status | implemented |
| [0049](0049-audit-schedule.md) | The audit schedule is adopted: weekly architecture, monthly for the others | superseded by 0096 |
| [0050](0050-reviewer-checks-docs-and-decisions.md) | The reviewer and the PR template check docs and decisions | implemented |
| [0051](0051-one-report-format-for-the-auditors.md) | One report format for the auditors, and no `Write` tool | implemented |
| [0052](0052-claude-code-settings-hooks-and-skills.md) | Shared Claude Code settings, hooks and skills | implemented |
| [0053](0053-source-row-buttons-reach-44px.md) | The buttons of a source row reach the 44 px touch target | implemented |
| [0054](0054-diagnostic-switch-is-two-pressed-buttons.md) | The diagnostic switch is two pressed-state buttons | implemented |
| [0055](0055-diagnostics-retry-and-offline.md) | A failed diagnostics request can be retried and says when offline | implemented |
| [0056](0056-garmin-personal-api-connector.md) | Garmin activities, read with a personal key | implemented |
| [0057](0057-caldav-checks-every-address.md) | CalDAV checks every address it requests | implemented |
| [0058](0058-claude-code-permissions-without-free-options.md) | Shared Claude Code permissions leave no free options on git | implemented |
| [0059](0059-linked-events-show-all-sources.md) | An event linked by hand shows all its sources, and keeps its unknown measures empty | implemented |
| [0060](0060-trace-viewer-full-screen.md) | A full-screen trace viewer, coloured by speed, with an optional map | implemented |
| [0061](0061-reading-page-for-an-entry.md) | An entry of the journal opens on a reading page | implemented |
| [0062](0062-webhook-example-names-the-measures.md) | The webhook examples name the tile's measures | implemented |
| [0063](0063-events-of-a-merged-tile-are-recognised.md) | Events that came with a merged tile are recognised by their source | implemented |
| [0064](0064-calendars-and-strava-after-a-merge.md) | Linked calendars and Strava imports find the events of a merged tile | implemented |
| [0065](0065-common-rules-tested-on-every-connector.md) | The same rules are tested on every connector | implemented |
| [0066](0066-app-imports-follow-the-common-rules.md) | The imports of the app follow the common rules | implemented |
| [0067](0067-lichess-account-follows-a-merged-tile.md) | The Lichess account of a device follows a merged tile | implemented |
| [0068](0068-time-to-resume-ends-with-the-first-event.md) | "Time to resume" ends with the first event of the period | implemented |
| [0069](0069-a-reading-follows-changes-of-its-link.md) | A reading follows the changes of its link | implemented |
| [0070](0070-apple-health-is-read-by-the-server-only.md) | Apple Health is read by the server only | implemented |
| [0071](0071-replace-the-secret-of-an-account.md) | The secret of an account can be replaced | implemented |
| [0072](0072-the-tabs-of-a-tile-are-components.md) | The tabs of a tile's page are components | implemented |
| [0073](0073-svelte-warnings-fail-the-check.md) | Svelte warnings fail the check | implemented |
| [0074](0074-moved-events-are-looked-up-per-batch.md) | Events of a merged tile are looked up per batch | implemented |
| [0075](0075-a-round-reads-several-accounts-at-once.md) | A round reads several accounts at once | implemented |
| [0076](0076-links-of-a-merge-made-offline.md) | The links of a merge made offline follow later | implemented |
| [0077](0077-events-that-reach-a-merged-tile-late.md) | Events that reach a merged tile late follow it | implemented |
| [0078](0078-a-file-import-stops-when-its-tile-goes.md) | A file import stops when its tile goes | implemented |
| [0079](0079-a-file-that-cannot-be-reached-is-not-lost.md) | A file that cannot be reached is not lost | implemented |
| [0080](0080-the-route-viewer-with-one-finger.md) | The route viewer works with one finger, edge to edge | implemented |
| [0081](0081-focus-follows-the-reading-page.md) | Focus follows the reading page | implemented |
| [0082](0082-a-measured-duration-reads-as-a-duration.md) | A measured duration reads as a duration everywhere | implemented |
| [0083](0083-a-round-reads-an-account-once.md) | A round reads an account once | implemented |
| [0084](0084-a-backup-says-which-files-it-lacks.md) | A backup says which attached files it lacks | implemented |
| [0085](0085-month-and-year-overview.md) | Month and year overview across tiles | implemented |
| [0086](0086-search-the-events.md) | The home search also finds events | implemented |
| [0087](0087-garmin-health-data.md) | Garmin health data are streams of the Garmin account | implemented |
| [0088](0088-a-map-of-every-route.md) | A map of every route, coloured by how often each place was passed | implemented |
| [0089](0089-the-statistics-follow-the-picked-period-and-measure.md) | The statistics follow the picked period and measure | implemented |
| [0090](0090-bars-of-totals-for-measures-that-add-up.md) | Bars of totals for the measures that add up | implemented |
| [0091](0091-the-maps-work-with-the-keyboard.md) | The maps work with the keyboard | implemented |
| [0092](0092-the-overview-keeps-its-tag-in-the-address.md) | The overview keeps its tag in the address | implemented |
| [0093](0093-one-rule-for-what-adds-up.md) | One rule for the measures that add up | implemented |
| [0094](0094-an-export-shows-its-progress.md) | An export shows its progress | implemented |
| [0095](0095-small-buttons-keep-a-44-px-target.md) | Small buttons keep a 44 px target | implemented |
| [0096](0096-ux-and-security-audits-weekly.md) | The UX and security audits run weekly | implemented |
| [0097](0097-one-table-of-units.md) | One table of units, read by the app and the server | implemented |
| [0098](0098-reading-a-history-again-completes-the-events.md) | Reading a history again completes the events | implemented |

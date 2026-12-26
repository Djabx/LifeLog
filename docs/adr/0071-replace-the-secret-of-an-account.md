# 0071. The secret of an account can be replaced

- Status: implemented
- Date: 2026-12-26
- Related: audit finding `ARCH-19`, [ADR 0056](0056-garmin-personal-api-connector.md)

## Context

Connector accounts could be added, read and removed, not changed. A Garmin key lasts from 30 days to one year, forge tokens and app passwords expire or are revoked. The only way was a new account with every link made again, and the events of forges and calendars kept naming the old account or link: their name and icon, the trash on removal and the cancelled dates no longer followed.

## Decision

`PATCH /api/v1/connectors/{connector}/accounts/{id}` takes the secret fields of the manifest's `form`, and nothing else. They are checked with the service as for a new account, sealed, and the account is read at once. Its id and its links stay. In the app, a button in the settings of the account shows only these fields. It works for every connector with a secret; there is nothing to write per connector.

A key of another account is refused when the service can tell (`Reader::same_account`): the login for a forge, the display name for Garmin. Steam and CalDAV name the account in their settings, which do not change. Lichess and a published calendar address cannot be checked.

## Options considered

- Edit the whole account, its address and user name included: another user name is another account, with other events.
- Accept any key: a mix of two people in one tile cannot be undone.

## How

`replace_secrets` in `server/src/accounts.rs`, `clean_secrets` in `manifest.rs`, `ReplaceSecret.svelte` and `secretForm` in the app. Tests on Garmin and CalDAV, and on the screen.

## Consequences

Someone who changes their display name in Garmin Connect, or their login on a forge, before replacing the key has to add the account again. The same field also adds a token to a Lichess account that had none.

## Progress

- [x] Route, button, tests, docs ([#417](https://github.com/Djabx/lifelog/pull/417))

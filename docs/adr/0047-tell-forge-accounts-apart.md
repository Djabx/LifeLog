# 0047. Tell accounts of one connector apart by their instance

- Status: implemented
- Date: 2026-12-16
- Related: Alex added gitlab.com and framagit.org accounts; both showed as « GitLab · Djabx » feeding a tile « Commits »

## Context

Two accounts of one forge kind looked identical (same name, icon and tile name) and the instance address was shown nowhere.

## Decision

A manifest may declare `account_detail`, the key of an account setting that tells accounts apart. The forge manifest sets it to `instance`. The app shows it under the account name (linked), names the tiles made from its streams « Commits · framagit.org », and the commit dialog shows `host/repo`. The core names no connector: it only reads the manifest key.

## Options considered

- Put the host in the stored account name on the server: rejected, existing accounts would keep the old name and the server would format display text.

## How

`connectors/manifest.schema.json`, `forge/manifest.json`, `lib/connectors/detail.ts`, `ConnectorAccounts`, `SourceRow`, `makeTile`, `EventDialog`; `docs/CONNECTORS.md`.

## Consequences

Tiles already made keep their name (rename them by hand). Calendar-discovered tiles get no suffix yet.

## Progress

- [x] manifest, app, tests, docs

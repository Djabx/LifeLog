# 0029. Commits to other repositories, read with GitHub's commit search

- Status: implemented
- Date: 2026-12-16
- Related: Alex's main GitHub use for years is pull requests to projects he is not a member of (nixpkgs); `/user/repos` does not list them. Follows ADR 0027.

## Context

A forge reading lists the account's repositories, then their commits. On GitHub that misses every project the account only contributes to.

## Options considered

- `GET /search/commits?q=author:<login>`: gives the hash, repository, date, address and the attributed login. Public repositories, default branches only. 30 requests a minute, 1000 results per query (hence date windows cut in two when needed).
- `GET /users/{login}/events`: last 90 days and 300 events only: no history.
- `/search/issues` with `is:merged`: pull requests, not commits; a squashed commit then needs another request each.
- GraphQL `contributionsCollection`: counts per repository and day, no commit hashes: events could not be idempotent.

## Decision

The first option, for GitHub only, on every reading with the same window as the repositories (`since`, or the resume point minus two days). Results go through the same rule as other commits (address, or login when none was typed), are merged by hash with the repository ones, and a failed search only logs: the reading stays valid. Requests are 2.1 s apart and at most 120 per reading.

## How

`Remote::search_commits` in `connectors/forge/server/remote.rs`, called from `read_link`; mock and test in `tests/forge.rs`; README, SPEC.

## Consequences

Not covered: private repositories the account is not a member of, non-default branches, commits GitHub cannot attribute to the account (an unverified address), and anything the search index has not caught up with yet (it can lag by hours; the 2-day overlap picks them up later). GitLab and Forgejo are unchanged.

## Progress

- [x] search, dedupe, test, docs

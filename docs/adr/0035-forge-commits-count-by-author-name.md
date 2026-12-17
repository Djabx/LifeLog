# 0035. A forge commit also counts when it carries the account's name

- Status: implemented
- Date: 2026-12-17
- Related: the user has several identities (personal, work) with other addresses and wants every commit of the account on every forge, whatever the address; a work GitLab read "11 commits of yours"; follows ADR 0027

## Context

A commit counts when its address is one the forge lists for the account, or, on GitHub and Forgejo, when the forge gives the commit's account. GitLab gives no account, so a commit made with an address of another identity (work laptop, alias, old domain) was silently left out. The reading's figure (`mine`, what one reading saw) was also taken for the total.

## Decision

With no address typed in the link, a commit also counts when its author name is the account's profile name (lowercase), on every forge: an identity changes the address, not the name. Typed addresses still mean only them. The profile name is kept in the account settings (`name`); an account added before reads it from the profile at each reading. The account line says "this time" for `mine` and adds `total`, the commits on the tile.

## Options considered

- Push events of the account (`/users/:id/events`): tied to the account, but they also carry colleagues' commits merged into a pushed branch, reach back three years and cost a call per push.
- Listing the addresses that carry the name and asking the user to type them: one more step, the opposite of the wish.

## How

`counts(commit, emails, login, name)`, `Commit.author`, `Me.name`, `Stats.total` in `connectors/forge/server`; text `forge.stats` (fr, en); docs: README, SPEC. Tests: counting by name (unit), GitLab link without and with typed addresses, stats of the three forges.

## Consequences

A namesake in the same repositories counts as the user's; typing the addresses in the link restricts it. A user whose identities use different names must type those addresses. GitHub's search is unchanged (by login).

## Progress

- [x] counting by name, stats, text, tests, docs

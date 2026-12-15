# 0022. Renovate commit types decide when a release is proposed

- Status: implemented
- Date: 2026-12-15
- Related: failed manual run of the Release workflow (run 49619979111)

## Context

Alex ran the Release workflow by hand and saw no release. The run was green: release-please logged « No user facing commits found since v0.40.0 - skipping ». Everything merged since v0.40.0 was `chore(deps)`, `build` or `ci`, which are hidden sections of the changelog, so release-please considers the changelog empty and opens no PR, whatever the trigger (checked in release-please 17.12.0: even with `--release-as`, an empty changelog is skipped). Renovate was configured to use `chore(deps)` for everything, so dependency and security updates never reach users until an unrelated `feat` or `fix` lands.

## Decision

- Runtime dependencies (npm `dependencies`, Cargo `dependencies`) are updated with `fix(deps):` commits.
- Security updates (Renovate `vulnerabilityAlerts`) use `fix(security):`.
- Dev and build dependencies, Nix, GitHub Actions and lock file maintenance stay `chore(deps):`: no release on their own.
- Runtime updates are grouped apart from dev ones so that a group has one commit type. `minimumReleaseAge`, schedule, automerge and the 0.x Cargo rules are unchanged.
- No code change for the manual run: it works, it just has nothing to release. The README says how to force a release (merge a `fix:` commit).

## Options considered

- Marking `chore` visible in the changelog: noisy, and every dev bump would trigger a release.
- A `Release-As` footer or a `release-as` input: still skipped when the changelog is empty.
- A workflow input that pushes an empty commit to `main`: needs a token that bypasses branch protection.

## How

`renovate.json` (rules and `vulnerabilityAlerts`; validated with `renovate-config-validator`), `README.md` (Releases), a comment in `release-please.yml`.

## Consequences

A weekly runtime update now produces a patch release PR that Alex merges (or not). Renovate must be on interactive mode for these rules to apply to open PRs; existing PRs keep their old title until rebased.

## Progress

- [x] Renovate rules and docs

# 0018. GitHub Actions are pinned by commit and run with a read-only token

- Status: implemented
- Date: 2026-12-15
- Related: audit finding SEC-6 (`audit/security.md`)

## Context

Workflows use third-party actions by major tag (`@v7`). A tag can be moved: a compromised action repository could run code in our jobs, which matters most for `release-please-action` (`contents: write`, `pull-requests: write`) and `cachix/install-nix-action`. `ci.yml` had no `permissions:` block, so its token took the repository's default, and Renovate had no preset to pin digests.

## Decision

- `ci.yml` gets `permissions: contents: read` (the other workflows already declare theirs, each with what it needs).
- Renovate extends `helpers:pinGitHubActionDigests`: it rewrites every `uses: owner/action@vN` to `@<sha> # vN` in one PR and keeps the SHAs current in the grouped « actions GitHub » update.
- The pins are made by Renovate rather than by hand: it resolves tags itself, and the session that wrote this ADR could not read the action repositories to look the commits up.

## Options considered

- Resolve and commit the SHAs by hand now: same result, but a one-off that nothing keeps current, and a wrong SHA breaks every workflow. Renovate does it with the same tooling that will update them.
- Dependabot for Actions: a second updater next to Renovate, rejected.

## How

`.github/workflows/ci.yml`, `renovate.json`, `README.md` (Dependencies). No code change.

## Consequences

The first Renovate run opens « Pin dependencies » for the actions (Alex merges it; automerge does not apply to pins). Until then actions are still tag-pinned. After it, a moved tag cannot change what our jobs run.

## Progress

- [x] read-only token for `ci.yml`
- [x] Renovate preset
- [x] Renovate's « Pin dependencies » PR merged (#308); it left three moving tags (`install-action@v2`, `install-nix-action@v32`, `release-please-action@v5`), pinned by hand afterwards from `git ls-remote` (tag commit in a `# vN` comment, Renovate keeps them current)

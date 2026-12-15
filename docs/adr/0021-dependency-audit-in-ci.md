# 0021. Dependency vulnerability scan in CI

- Status: implemented
- Date: 2026-12-15
- Related: audit finding SEC-9 (`audit/security.md`)

## Context

Renovate keeps dependencies current, but nothing told us when a version we run has a known vulnerability, and the first audit could not run `cargo audit` or `pnpm audit`. Run by hand for this fix: `pnpm audit --prod` found nothing; `cargo audit` found one advisory (RUSTSEC-2023-0071, `rsa` 0.9.10, via `openidconnect`) and two « unmaintained » notices (`chrono` RUSTSEC-2026-0543, `chrono-tz` RUSTSEC-2026-0555).

## Decision

- A workflow `audit.yml`: `cargo audit` (server) and `pnpm audit --prod --audit-level=moderate` (app), every Monday morning, on a change to a lock file or to its own config, and on demand. A vulnerability fails the job (GitHub then mails the repository owner); « unmaintained » notices stay warnings.
- RUSTSEC-2023-0071 is accepted in `server/.cargo/audit.toml` with its reason: `openidconnect` only verifies RS256 signatures with the provider's public key, and the Marvin timing attack concerns private-key operations, which this server never does. The entry is to be removed when `openidconnect` moves to a patched `rsa`.
- `pnpm audit` covers production dependencies only (what ships to the browser).

## Options considered

- `cargo deny`: also checks licences and duplicate crates, but needs a policy file to maintain; `cargo audit` answers the question asked. Can be added later.
- Running the scan inside the main CI: it would turn unrelated PRs red when an advisory appears; a separate weekly job fails on its own schedule instead.

## How

`.github/workflows/audit.yml`, `server/.cargo/audit.toml`, `README.md`. Both commands were run locally: `cargo audit` exits 0 with the entry above.

## Consequences

A new advisory shows up within a week at most, as a failed scheduled run. The chrono notices are not vulnerabilities, but `chrono`/`chrono-tz` are used everywhere (`jiff` or `time` would be the way out): worth an architecture decision, not done here.

## Progress

- [x] workflow, accepted advisory with reason, README
- [ ] decide about the unmaintained `chrono`/`chrono-tz` (not a security fix)

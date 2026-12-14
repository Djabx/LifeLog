# 0010. English outside the UI, coded app errors, a pinned Rust

- Status: implemented
- Date: 2026-12-14
- Related: audit finding `ARCH-10` (`audit/architecture.md`)

## Context

Small debts with a running cost:

- French outside the UI strings, against the repository's rule: errors thrown by the app's data layer reached English users as they were (`Tuile introuvable`, `Format de fichier non reconnu`, `Annulé`), and the server's errors, logs and CI/Nix comments were French.
- Ten `eslint-disable` comments, but ESLint is not installed.
- The HTTPS test servers used rustls's `ring` provider under `#[allow(deprecated)]`.
- CI used a floating Rust `stable` with `clippy -D warnings`, while Nix pins nixpkgs, so a new stable release could turn unrelated PRs red.

## Decision

- **App errors are coded**: the data layer throws `coded('err.…', values)` (`app/src/lib/errors.ts`); the message carries the i18n key, and `db/client.ts` turns it into a sentence with `t()` when the worker answers. Code on the page (WebAuthn) uses `t()` directly.
- **Server text in English**: API errors, logs and connector error texts. The app already translates coded server errors (`serr.…`). Webhook chat messages (per-webhook language) and test data stay as they are.
- **Dead `eslint-disable` lines removed** (adding ESLint is a separate choice).
- **Test TLS on aws-lc-rs**, rustls's current default provider, as a dev dependency only (the server itself is unchanged).
- **Rust pinned** in `server/rust-toolchain.toml` to the nixpkgs version (1.99.1 in nixos-26.11); CI runs `rustup toolchain install` instead of `dtolnay/rust-toolchain@stable`.

## Options considered

- **Translating in the worker**: the worker has no language setting (no `localStorage`) and would need it passed on every call.
- **ESLint added to `pnpm check`**: more tooling and rules to agree on; the comments were dead either way.
- **ring without the deprecated call**: rustls offers none; its builder without a provider is deprecated too.

## How

`app/src/lib/{errors,db/client,db/store,db/export-read,db/api,db/sql,sync/webauthn}.ts`, `app/src/lib/i18n/{fr,en}.ts`, `server/src/**`, `connectors/*/server/**`, `server/Cargo.toml`, `server/tests/common/https.rs`, `server/rust-toolchain.toml`, `.github/workflows/*`, `nix/*`, `README.md`.

## Consequences

- An English user reads English errors; a new data-layer error needs an `err.*` key in both languages (the type of `coded` only accepts existing keys).
- Rust moves with nixpkgs: bump `rust-toolchain.toml` with the flake.
- CI builds aws-lc-sys for the tests (a C build, about a minute without cache).

---
name: open-pr
description: Open a LifeLog pull request. Use when work on a branch is ready to ship, or when a task needs several stacked PRs.
---

Follow these steps in order; each rule comes from `CLAUDE.md`.

1. **Rebase.** `git fetch origin`, then rebase the branch on `origin/main` (for a stacked PR: on the previous PR's branch, and rebase the rest of the stack on `main` after each merge). Keep history lean: one commit per change, fixups folded in.
2. **Commits.** Conventional Commits in English (`feat(app): …`, `fix(server): …`, `docs: …`), each commit exactly what its message says.
3. **Tests.** New features and fixes ship with tests; run what the diff touches (`pnpm test && pnpm check` in `app/`, `cargo test` in `server/`, CI enforces the 80% coverage floor; `pnpm coverage` or `cargo llvm-cov --ignore-filename-regex 'main\.rs'` shows it locally).
4. **Docs and decisions.** A structuring design choice has its ADR, indexed and linked (`docs/check-adr.sh`); the reason of a smaller one is in the commit body, never only in the PR; `README.md`, `docs/SPEC.md`, `docs/CONNECTORS.md` follow a behaviour change; `docs/MODEL.md` and its SQL view follow a table change (skill `change-model`); the row of `audit/*.md` is updated when the PR resolves a finding.
5. **Captures.** A visible UI change needs screenshots: run the `screenshots` agent, show them to Alex in the project thread or attach them, and say which in the PR (only a major visual change needs Alex's look before the PR).
6. **Review.** Run the `reviewer` agent on the branch, fix what it reports, and give its verdict in the PR.
7. **Open the PR.** Fill every heading of `.github/pull_request_template.md` and keep its checkboxes (a box that does not apply says why), link the ADR, say which PR it is stacked on. Push with `git push -u origin <branch>`; PR text is in English. Once the PR has its number, put it in the `audit/*.md` rows and the ADRs that wait for it (fold it into the commit, push with `--force-with-lease`, rebase the PRs stacked above): `docs/check-adr.sh` fails on `(PR pending)` in `audit/`.

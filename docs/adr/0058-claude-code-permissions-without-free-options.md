# 0058. Shared Claude Code permissions leave no free options on git

- Status: implemented
- Date: 2026-12-23
- Related: audit finding SEC-11 (`audit/security.md`); refines the permission list of [ADR 0052](0052-claude-code-settings-hooks-and-skills.md)

## Context

`.claude/settings.json` lets Claude Code run some commands without asking. A `:*` rule accepts any option after the prefix, and two groups go further than "safe":

- `git fetch:*` accepts `--upload-pack=<command>`, which runs a command; `git diff:*`, `git log:*` and `git show:*` accept `--output=<file>`, which writes a file.
- The `cargo` and `pnpm` rules, `docs/model-sql.py` and `docs/check-adr.sh` run code of the checked-out branch.

An agent steered by untrusted text could use either.

## Decision

- `git fetch` is allowed in the two exact forms we use, `git fetch origin` and `git fetch origin main`. Any other form asks.
- The rules for `git status`, `diff`, `log` and `show` are removed: Claude Code already runs the read-only forms of `git` without asking, and checks their options itself.
- The rules that run repository code stay, and are a stated trust in the checked-out code. They fit our own branches. Before checking out a branch from someone else (a fork's pull request), read its diff first, or run Claude Code without these rules (`claude --setting-sources user`).

## Options considered

- Remove the `cargo` and `pnpm` rules too: closes the second group, but asks at each test run, which ADR 0052 set out to avoid, while all branches are written by the maintainer or the project's agents. Dropped.
- Deny patterns on the dangerous options: Claude Code's documentation calls patterns on arguments fragile, and the list would never be complete. Dropped.

## How

`.claude/settings.json` and the Development section of `README.md`. No app or server code, so no tests.

## Consequences

Fetching another branch by name asks for permission once per form. The trust in the checked-out code is written down, not enforced.

## Progress

- [x] settings and README

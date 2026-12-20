# 0052. Shared Claude Code settings, hooks and skills

- Status: implemented
- Date: 2026-12-20
- Related: study "best practices for Claude Code" (`claude-code-best-practice` repository); `PROC-*` audit findings about slips in manual procedures (ADR 0046, 0050)

## Context

The project shares sub-agents (`.claude/agents/`) and rules (`CLAUDE.md`) but nothing else. Every session asks permission for the same safe commands, nothing keeps the server key unread, formatting is checked only by CI (`pnpm format:check` failed more than once on the second prettier config of `connectors/*/app`), and the procedures that recur (open a PR, add an ADR, change the model) live in `CLAUDE.md`, in memory and in agent texts, where they are applied by hand and sometimes missed (duplicate ADR numbers 0026 and 0033).

## Decision

Take three practices, in three stacked PRs:

1. A shared `.claude/settings.json`: allow the safe test, format, build and read-only git commands, ask before `git push` and `rm`, deny reading `*.key` files and `.env`. Personal overrides go to `.claude/settings.local.json` (ignored).
2. A formatting hook (`.claude/hooks/format.sh`, `PostToolUse` on `Edit` and `Write`) that formats the edited file with the same tools and configs as CI, and regenerates the model files after a migration or `docs/MODEL.md` edit.
3. Three skills in `.claude/skills/`: `open-pr`, `new-adr` and `change-model`, each holding the steps of `CLAUDE.md` for that task.

The `process-auditor` also checks that settings, hooks and skills stay in line with `CLAUDE.md` and the CI.

## Options considered

- Community workflow frameworks (Spec Kit, BMAD, OpenSpec…): they overlap with our ADRs, stacked PRs and audits and add their own vocabulary and context cost. Dropped.
- Slash commands (`.claude/commands/`): skills cover the same need and load on demand. Dropped.
- Sandbox mode and `bypassPermissions`: the sandbox breaks `git` and `gh`, and project settings ignore `bypassPermissions`. Dropped.
- A `PreToolUse` hook that blocks a commit when generated files are stale: CI already checks it (`model-sql.py --check`); the hook regenerates instead of blocking.

## How

- `.claude/settings.json`, `.gitignore` (`settings.local.json`, `CLAUDE.local.md`), `CLAUDE.md` and the Development section of `README.md` point to them.
- `.claude/hooks/format.sh` and its `hooks` entry in `settings.json`; it must never fail an edit (errors go to stderr, exit code 0).
- `.claude/skills/<name>/SKILL.md`, one per task.
- `.claude/agents/process-auditor.md` scope line.
- No app or server code changes, so no new tests; the hook script is tried by hand on one file of each kind.

## Consequences

Fewer permission prompts, formatting failures caught while editing, procedures in one place. A hook runs on every edit, so it must stay fast and quiet. The permission lists need an occasional review when the toolchain changes.

## Progress

- [x] Shared settings (PR 1)
- [x] Formatting hook (PR 2)
- [x] Skills and auditor scope (PR 3)

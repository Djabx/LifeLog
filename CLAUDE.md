# LifeLog

- Everything in the repo is written in English (code, docs, commits, PRs); only UI strings are localized.
- Conventional Commits; open PRs from a branch rebased on `main`; each new feature ships with tests (coverage target 80%).
- Commands: see the Development section of `README.md`.
- Data model: `docs/MODEL.md` describes the objects (tile, measure, event, stream, account, link) and their relations. Update it in the same PR as any change to a table, a column or a link between objects, then run `python3 docs/model-sql.py` (CI checks the generated SQL view).
- Documentation: keep it up to date with every change, in the same PR (`README.md`, `docs/SPEC.md`, `docs/MODEL.md` and its SQL view, `docs/CONNECTORS.md`, whichever the change touches).
- Decisions: a structuring design choice (one that later work must follow, or that is costly to undo) is traced by an ADR in `docs/adr/` (what, why, how; when and how in `docs/adr/README.md`). Write it before the code, link it from the PR, and keep its status and progress up to date. The reason of any smaller choice goes in the commit body; never leave a decision only in a PR.
- Stacked PRs: when one task needs several PRs, stack them (each PR based on the previous PR's branch, as a GitHub stack) so they can be merged in one go. After each merge, rebase the rest of the stack on `main`.
- Claude Code setup: shared permissions in `.claude/settings.json` (ADR 0052); personal overrides in the ignored `.claude/settings.local.json`; `.claude/hooks/format.sh` formats edited files and regenerates the model files; the skills `open-pr`, `new-adr` and `change-model` (`.claude/skills/`) hold the steps of those tasks.

## Sub-agents (`.claude/agents/`)

Use them: they run on cheaper models.

- Before changing code you do not know yet, run `explorer` to find where it lives (read-only, Haiku) instead of searching yourself.
- For any visible UI change that needs captures, run `screenshots` (Haiku) to build the app and take them.
- Before opening a PR, run `reviewer` (Sonnet, read-only) on the branch and fix what it reports.
- Regular audits: `ux-auditor`, `security-auditor`, `architect` and `process-auditor` (rules and agent definitions) advise and record findings in `audit/*.md` (see `docs/AUDITS.md`); never fix without Alex's agreement, and when a PR resolves a finding, update its row in `audit/` in the same PR.

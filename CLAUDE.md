# LifeLog

- Everything in the repo is written in English (code, docs, commits, PRs); only UI strings are localized.
- Conventional Commits; open PRs from a branch rebased on `main`; each new feature ships with tests (coverage target 80%).
- Commands: see the Development section of `README.md`.
- Data model: `docs/MODEL.md` describes the objects (tile, measure, event, stream, account, link) and their relations. Update it in the same PR as any change to a table, a column or a link between objects, then run `python3 docs/model-sql.py` (CI checks the generated SQL view).

## Sub-agents (`.claude/agents/`)

Use them: they run on cheaper models.

- Before changing code you do not know yet, run `explorer` to find where it lives (read-only, Haiku) instead of searching yourself.
- For any visible UI change that needs captures, run `screenshots` (Haiku) to build the app and take them.
- Before opening a PR, run `reviewer` (Sonnet, read-only) on the branch and fix what it reports.

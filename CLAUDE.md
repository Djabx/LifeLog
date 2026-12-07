# LifeLog

- Everything in the repo is written in English (code, docs, commits, PRs); only UI strings are localized.
- Conventional Commits; open PRs from a branch rebased on `main`; each new feature ships with tests (coverage target 80%).
- Commands: see the Development section of `README.md`.
- Sub-agents in `.claude/agents/`: `explorer` (find where code lives, read-only, cheap), `screenshots` (run the app and take Playwright captures), `reviewer` (review the diff before a PR).

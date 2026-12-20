---
name: new-adr
description: Add an architecture decision record (ADR) in docs/adr/. Use before the code of any feature, evolution, accepted audit finding or fix that needs a design choice.
---

Rules are in `docs/adr/README.md`; this is the checklist.

1. `git fetch origin`, then list `docs/adr/` on `origin/main` and in open PRs (`gh api repos/{owner}/{repo}/pulls`) and take the next free number. Two ADRs must never share a number.
2. Copy `docs/adr/0000-template.md` to `docs/adr/NNNN-short-title.md`. English; fill Context, Decision, Options considered (say why the others were dropped), How (areas, PR slicing, tests), Consequences, Progress.
3. Status `proposed` until Alex agrees, then `accepted`, then `implemented` with the PR links. An accepted ADR is not rewritten: a changed decision is a new ADR that supersedes it.
4. Add the row to the index in `docs/adr/README.md` with the same status as the file.
5. Run `docs/check-adr.sh`; it must pass.
6. For an audit finding, link the ADR in the finding's row of `audit/*.md`.
7. Commit the ADR first in the PR, before the code, and link it from the PR body.

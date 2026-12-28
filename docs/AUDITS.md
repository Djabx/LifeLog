# Regular audits

Four sub-agents (`.claude/agents/`) audit the project and advise. They never change code: their findings are recommendations, and nothing is fixed without the maintainer's agreement.

| Agent | Area | Living file |
| --- | --- | --- |
| `ux-auditor` | Usability, accessibility, consistency and mobile/PWA behaviour of the UI | `audit/ux.md` |
| `security-auditor` | Authentication, authorization, input handling, secrets, privacy, supply chain, deployment | `audit/security.md` |
| `architect` | Model, structure, evolvability, performance constraints, tests, documentation, technical debt | `audit/architecture.md` |
| `process-auditor` | How we work: `CLAUDE.md` rules, the agent definitions themselves, ADR and PR practice, audit follow-up | `audit/process.md` |

## The `audit/` files

Each file is a table of findings with a stable ID (`UX-1`, `SEC-1`, `ARCH-1`), a priority (P1 fix soon, P2 plan, P3 nice to have), a status (`open`, `planned`, `fixed`, `rejected`), the location (`path:line`) and notes.

- An audit adds new findings as `open`, refreshes the location of existing ones, and updates `Last audit`. It only edits its own file and never touches code.
- **Developers keep the file in sync**: the PR that resolves a finding sets it to `fixed` (with the PR number, added as soon as the PR is open; CI refuses the placeholder `(PR pending)`) in the same commit set; a finding the maintainer declines becomes `rejected` with the reason; an accepted one becomes `planned` with a link.
- A finding whose fix is a structuring design choice gets an ADR (see [`docs/adr/README.md`](adr/README.md)); link it in the row's notes. For any other, the notes say what was done and why.
- Fixed and rejected rows stay, so audits do not raise them again. Prune rows fixed for a long time only in a dedicated commit.

## Report format (all auditors)

- Read the audit file first. Add new findings as `open` rows with the next ID, refresh the location of existing ones, leave `fixed` and `rejected` rows alone unless the problem came back (then reopen with a note), and update `Last audit`: the date, the commit audited, what was covered and what was not.
- Ten new findings at most, ordered by priority, each backed by evidence, with a suggested fix and a rough size (S/M/L). English only. Priorities: P1 fix soon (bug, risk, blocker), P2 worth planning, P3 nice to have.
- Reply with a summary of five lines at most: verdict, new P1 items, and what changed in the file. If nothing important, say so in one line.
- The auditors have `Edit` but not `Write`: they update their one file in place. `architect` runs on `opus` because it reads across the whole code base and the model, and its first run found real, verified findings; the others run on `sonnet`. Try `sonnet` for `architect` on a run and compare if the cost matters.

## Running an audit

Ask Claude to run the agent (for example "run the `architect` agent on main"), or let the scheduled run do it. The agent updates its file and replies with a short summary of what is new. The changes go through a normal PR.

## Schedule

Scheduled runs (routines of the project) open one PR each, with only the audit file, and write to the maintainer only for a new P1 or an important recommendation. Once the maintainer agrees to the fixes, they go on that PR or are stacked on it, so that everything merges at once.

| Audit | When |
| --- | --- |
| `ux-auditor` | Weekly, on Monday |
| `security-auditor` | Weekly, on Wednesday |
| `architect` | Weekly, on Friday |
| `process-auditor` | Monthly, on the first Monday |

A run that finds nothing new opens no PR. The rhythm follows the pace of the features ([ADR 0096](adr/0096-ux-and-security-audits-weekly.md)); any audit can also be asked for by hand.

# Regular audits

Three read-only sub-agents (`.claude/agents/`) audit the project and advise. They never change code: their reports are recommendations, and nothing is fixed without the maintainer's agreement.

| Agent | Area |
| --- | --- |
| `ux-auditor` | Usability, accessibility, consistency and mobile/PWA behaviour of the UI |
| `security-auditor` | Authentication, authorization, input handling, secrets, privacy, supply chain, deployment |
| `architect` | Model, structure, evolvability, performance constraints, tests, documentation, technical debt |

## Running an audit

Ask Claude to run the agent (for example "run the `architect` agent on main"), or let the scheduled run do it. Each report is short, prioritised (P1 fix soon, P2 plan, P3 nice to have) and cites `path:line`.

## Schedule (proposed)

Weekly, one audit per agent, on different days: UX on Monday, security on Wednesday, architecture on Friday. A report is sent to the maintainer only when it contains a P1 finding or an important recommendation; otherwise the run stays silent.

## Decisions log

Findings the maintainer accepted or rejected are listed here so that audits do not repeat them.

- _(none yet)_

# 0034. GitHub's commit search reads the whole history, in steps

- Status: implemented
- Date: 2026-12-16
- Related: Alex: with the search (ADR 0029) only one GitHub commit shows, from the day before, while he made many for years; follows ADR 0029

## Context

A reading looks back only two days before the previous one (`OVERLAP`), which is right for repositories. The search of ADR 0029 was added inside that same window, so a link that had already been read before it existed (all of Alex's) only searched the last two days and never the past. Even a fresh link could stop short: one reading makes at most 120 search calls (GitHub allows 30 a minute), and a long history cut in many periods needs more, with no memory of where it stopped.

## Decision

The link keeps `search_back` in its state: the date down to which the search has read (`null`: all of it; absent: not started, as for every link read before). A reading searches newest first, stops at its budget of 120 calls and stores where it stopped; the next reading carries on from there, until the start of the history (the link's start date, else 2008). While it is not done, the periods since the last reading are searched too. A reimport, or new link settings, start over. The 120 calls are shared by the periods of a reading (what is new since the last reading first, then the history, with a pause between), so a reading stays near 4 minutes. A failed search keeps the previous mark (a link that has not started leaves `search_back` out, never `null`); a failed search of the new part is not retried once it is older than the two-day overlap, as before. Nothing changes for repositories, or for GitLab and Forgejo (no search).

## Options considered

- A "search the whole history" button: one more gesture, and it forgets the case of a long history.
- Raising the call budget: a reading would block for tens of minutes on a large history.
- A depth setting: the link's existing start date already limits the depth.

## How

`remote::search_commits(login, from, until)` returns the commits and where it stopped (`Searched`), with a `SearchBudget` (calls, pause) so a test can use a small one; `Back`, `search_plan` and `search_back` in `connectors/forge/server/mod.rs`; docs: SPEC, README. Tests: a legacy link reads the history, then only what is new; a failed search leaves the mark unset; a search without enough calls says where to resume; the plan of periods.

## Consequences

An old account fills in over its first readings (about 4 minutes of calls each, every 30 minutes), newest first. The 1000-result window per period and public default branches only remain as in ADR 0029.

## Progress

- [x] state, search in steps, tests, docs

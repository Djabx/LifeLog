# 0050. The reviewer and the PR template check docs and decisions

- Status: implemented
- Date: 2026-12-19
- Related: audit finding `PROC-4`; `PROC-1`, `PROC-2` (the slips it would have caught)

## Context

The `reviewer` agent checked tests, commits, language and UX, and the PR template only asked about tests, coverage and screenshots. The rules of `CLAUDE.md` about ADRs, `docs/MODEL.md`, the other docs, audit rows and stacked PRs were checked by nobody, and those are the points that slipped (duplicate ADR numbers, stale statuses).

## Decision

Add a "Docs and decisions" check to the `reviewer` agent and a matching section of three boxes to the PR template.

## Options considered

- A CI check per rule: only the ADR index is mechanical (ADR 0046); the rest needs judgement, which is what the reviewer is for.

## How

`.claude/agents/reviewer.md`, `.github/pull_request_template.md`.

## Consequences

The reviewer reports more points; the PR template gets longer by three lines.

## Progress

- [x] Reviewer and template updated

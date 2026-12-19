# 0046. ADR numbers and the ADR index are checked by CI

- Status: implemented
- Date: 2026-12-19
- Related: audit finding `PROC-1`; PRs #335, #337, #346 (the duplicates)

## Context

Two ADRs shared 0026 and two shared 0033: parallel branches each took "the next free number". Six ADRs (0026 forge, 0027 to 0031) were missing from the index, and the index was out of order. The rule "add the ADR to the index in the same PR" existed but nothing checked it.

## Decision

A script, `docs/check-adr.sh`, fails when two ADR files share a number, when a file is missing from the index of `docs/adr/README.md`, or when the index status differs from the status in the file. CI runs it on every PR. The two duplicates are renumbered to 0047 and 0048, and the index is rebuilt in order.

## Options considered

- Generate the index from the files: rejected for now, the index is read on GitHub and a generated file would need its own check anyway.
- Only write the rule down: that is the situation that failed.

## How

`docs/check-adr.sh` plus an `adr` job in `.github/workflows/ci.yml`. The rule in `docs/adr/README.md` says to take the next number after `git fetch` and a look at `docs/adr`, and that a collision is renumbered by the PR that merges second.

## Consequences

A collision between two parallel branches now shows up as a red check on the second PR to merge, which renumbers its ADR. Statuses must be kept equal in the file and in the index.

## Progress

- [x] Renumber the duplicates, rebuild the index
- [x] Script and CI job

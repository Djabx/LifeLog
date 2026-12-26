# 0073. Svelte warnings fail the check

- Status: implemented
- Date: 2026-12-26
- Related: audit finding `ARCH-21`

## Context

`pnpm check` printed 78 warnings, all for two forms that Svelte 5.63 deprecates: the `class:` directive and `{@const}`. Svelte 6 may remove them. The list was long enough to hide a new warning, such as an unused style or an accessibility problem.

## Decision

The code uses the replacements, `class={[…]}` or `class={{…}}` and `{const … = $derived(…)}`, and `pnpm check` runs with `--fail-on-warnings`, so CI refuses a new warning.

## Options considered

- Silence the two codes in the Svelte config: the work would come back in one block with Svelte 6.
- Convert without the flag: the list would grow again.

## How

`npx sv migrate const` for the constants, a script for the 66 directives, then a read of the whole diff. The rendered classes are the same.

## Consequences

A Svelte update that deprecates something else fails its Renovate PR until the code is converted. When this cannot be done at once, the code is listed in `--compiler-warnings` with a link to the issue.

## Progress

- [x] Conversion and flag ([#419](https://github.com/Djabx/lifelog/pull/419))

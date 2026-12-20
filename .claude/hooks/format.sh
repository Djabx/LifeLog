#!/usr/bin/env bash
# PostToolUse hook (Edit|Write): formats the edited file the way CI checks it, and regenerates the
# model files after a migration or MODEL.md edit (ADR 0052). Never fails the edit: problems go to stderr.
root="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
file=$(jq -r '.tool_input.file_path // empty' 2>/dev/null)
[ -n "$file" ] && [ -f "$file" ] || exit 0

prettier() { # same invocation as `pnpm format:check`: run from app/, connector app code with its config
  [ -d "$root/app/node_modules" ] || return 0
  (cd "$root/app" && pnpm exec prettier "$@") >/dev/null 2>&1 || echo "format hook: prettier failed on $file" >&2
}

case "$file" in
  "$root"/connectors/*/app/*.ts | "$root"/connectors/*/app/*.svelte | "$root"/connectors/*/app/*/*)
    case "$file" in *.ts | *.svelte) prettier --config .prettierrc.json --write "$file" ;; esac ;;
  "$root"/app/src/*.ts | "$root"/app/src/*.svelte | "$root"/app/src/*.css | "$root"/app/src/*.json | \
    "$root"/app/public/*.json | "$root"/app/*.ts | "$root"/app/*.json | "$root"/app/*.yaml | \
    "$root"/connectors/*.json | "$root"/connectors/*/*.json | "$root"/.github/*.yml | "$root"/.github/*/*.yml)
    prettier --write "$file" ;;
  *.rs)
    rustfmt --edition 2021 "$file" >/dev/null 2>&1 || echo "format hook: rustfmt failed on $file" >&2 ;;
esac

case "$file" in
  "$root"/server/migrations/sqlite/*.sql | "$root"/docs/MODEL.md)
    (cd "$root" && python3 docs/model-sql.py >/dev/null) || echo "format hook: docs/model-sql.py failed" >&2 ;;
esac
exit 0

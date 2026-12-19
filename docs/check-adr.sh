#!/usr/bin/env bash
# Checks docs/adr: no two ADRs share a number, and every ADR file is in the index of
# docs/adr/README.md with the status written in the file (ADR 0046). Run from anywhere.
set -euo pipefail
cd "$(dirname "$0")/adr"
fail=0

dups=$(ls [0-9][0-9][0-9][0-9]-*.md | cut -c1-4 | sort | uniq -d)
for n in $dups; do
  echo "ADR number $n is used twice: $(ls "$n"-*.md | tr '\n' ' ')"
  fail=1
done

for f in [0-9][0-9][0-9][0-9]-*.md; do
  [ "$f" = 0000-template.md ] && continue
  status=$(grep -m1 '^- Status:' "$f" | sed 's/^- Status: *//')
  if ! grep -qF "]($f) |" README.md; then
    echo "$f is not in the index of docs/adr/README.md"
    fail=1
  elif ! grep -F "]($f) |" README.md | grep -qF "| $status |"; then
    echo "$f: the index does not say '$status'"
    fail=1
  fi
done

exit $fail

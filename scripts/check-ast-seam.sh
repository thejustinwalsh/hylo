#!/usr/bin/env bash
# Stage 0 AST seam ratchet (docs/architecture.md).
#
# The lowering is being moved off TypeScript's AST and onto the seam in
# packages/core/src/ast/. This check is what makes that migration finish.
#
# It fails two ways, and both matter:
#   1. a file NOT on the allowlist imports TypeScript  -> a new bypass
#   2. a file ON the allowlist no longer imports it    -> a stale line to delete
#
# (2) is the ratchet. Without it the list stops shrinking and stops meaning
# anything. The list only ever gets shorter; when it is empty, delete it and the
# allowlist branch below.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

ALLOWLIST="packages/core/ast-seam-allowlist.txt"

if [ ! -f "$ALLOWLIST" ]; then
  echo "FAIL: ast seam. Missing $ALLOWLIST."
  exit 1
fi

actual="$(grep -rl 'from "typescript"' packages/core/src | sort)"
entries="$(grep -v -e '^#' -e '^[[:space:]]*$' "$ALLOWLIST")"
# "boundary:" entries are the seam's own adapter, where TypeScript belongs.
# Bare entries are migration debt, and only those are counted as remaining.
boundary="$(printf '%s\n' "$entries" | sed -n 's/^boundary:[[:space:]]*//p' | sort)"
debt="$(printf '%s\n' "$entries" | grep -v '^boundary:' | sort)"
allowed="$(printf '%s\n%s\n' "$boundary" "$debt" | grep . | sort)"

new_bypass="$(comm -23 <(printf '%s\n' "$actual") <(printf '%s\n' "$allowed"))"
stale_entry="$(comm -13 <(printf '%s\n' "$actual") <(printf '%s\n' "$allowed"))"

status=0

if [ -n "$new_bypass" ]; then
  echo "FAIL: ast seam. These files import TypeScript directly and are not on the allowlist:"
  printf '       %s\n' $new_bypass
  echo "       The lowering talks to packages/core/src/ast/, not to TypeScript."
  echo "       If this coupling is genuinely unavoidable, say why in the commit and add the line."
  status=1
fi

if [ -n "$stale_entry" ]; then
  echo "FAIL: ast seam. These files no longer import TypeScript but are still on the allowlist:"
  printf '       %s\n' $stale_entry
  echo "       Delete those lines from $ALLOWLIST. The list only shrinks, and it only"
  echo "       shrinks if migrating a file is the same commit that removes its line."
  status=1
fi

if [ "$status" -ne 0 ]; then
  exit 1
fi

remaining="$(printf '%s\n' "$debt" | grep -c . || true)"
echo "ok: ast seam ($remaining files still to migrate off TypeScript)"

#!/bin/sh
# Builds the pinned Hermes into .reports/hermes-<revision>, once for each target.
#   toolchain.sh [macos] [ios-sim] [ios] [android]
# It is Meta's branch static_h of December 24, 2026 (MIT). A target takes some minutes.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
revision=$(cat "$here/revision")
out="$root/.reports/hermes-859a8cef"
source="$root/.reports/hermes-source"
export TMPDIR="$root/.reports/tmp"
mkdir -p "$TMPDIR"
[ "$(uname -sm)" = "Darwin arm64" ] || { echo "The experiments run on an Apple silicon Mac." >&2; exit 1; }

. "$here/engine-stamp.sh"
missing=
for target in "$@"; do
  [ "$(git -C "$out/source" rev-parse HEAD 2>/dev/null || true)" = "$revision" ] &&
    engine_matches "$out" "$target" 2>/dev/null || missing="$missing $target"
done
[ -n "$missing" ] || exit 0
if [ "$(git -C "$source" rev-parse HEAD 2>/dev/null || true)" != "$revision" ]; then
  git init -q "$source"
  git -C "$source" fetch -q --depth 1 https://github.com/meta/hermes.git "$revision"
  git -C "$source" checkout -q --detach "$revision"
fi
HERMES_JIT=1 "$here/build-engine.sh" "$source" "$out" $missing >"$TMPDIR/hermes-build.log" 2>&1 ||
  { tail -20 "$TMPDIR/hermes-build.log" >&2; exit 1; }

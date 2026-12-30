#!/bin/sh
# Builds the pinned Hermes into .reports/hermes-<revision>, once for each target.
#   toolchain.sh [--release] [macos] [ios-sim] [ios] [android]
# The pin includes typed float array and TypeScript patches on Meta static_h (MIT).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
revision=$(cat "$here/revision")
out="$root/.reports/hermes-$(cut -c1-8 "$here/revision")"
profile=
if [ "${1:-}" = --release ]; then
  profile=release
  shift
  out="$out-release"
  # Keep the lean, JIT-free VM separate from the profiling build.
  export HERMES_JIT=0 HERMES_DEV=0 HERMES_LEAN=1 HERMES_LTO=1
else
  export HERMES_JIT=1
fi
source="$root/.reports/hermes-source-$revision"
export TMPDIR="$root/.reports/tmp"
mkdir -p "$TMPDIR"
[ "$(uname -sm)" = "Darwin arm64" ] || { echo "Build the Hermes toolchain on an Apple silicon Mac." >&2; exit 1; }

. "$here/engine-stamp.sh"
missing=
for target in "$@"; do
  [ "$(git -C "$out/source" rev-parse HEAD 2>/dev/null || true)" = "$revision" ] &&
    engine_matches "$out" "$target" "$profile" 2>/dev/null || missing="$missing $target"
done
[ -n "$missing" ] || exit 0
if [ "$(git -C "$source" rev-parse HEAD 2>/dev/null || true)" != "$revision" ]; then
  git init -q "$source"
  git -C "$source" fetch -q --depth 1 https://github.com/thejustinwalsh/hermes.git "$revision"
  git -C "$source" checkout -q --detach "$revision"
fi
"$here/build-engine.sh" "$source" "$out" $missing >"$TMPDIR/hermes-build.log" 2>&1 ||
  { tail -20 "$TMPDIR/hermes-build.log" >&2; exit 1; }

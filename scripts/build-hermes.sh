#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/hermes-build.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
echo "Building Hermes under $work"
revision=2c0e8ff2003a70fb336895f5c3965539ec01a2b2
git init -q "$work/source"
GIT_TERMINAL_PROMPT=0 git -C "$work/source" -c credential.helper= fetch --depth=1 https://github.com/facebook/hermes.git "$revision"
git -C "$work/source" checkout -q --detach "$revision"
test "$(git -C "$work/source" rev-parse HEAD)" = "$revision"
cmake -S "$work/source" -B "$work/build" -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build "$work/build" --parallel "${JOBS:-4}" --target hermes hermesc
mkdir -p "$root/vendor/hermes/bin"
cp "$work/build/bin/"{hermes,hermesc} "$root/vendor/hermes/bin/"
cp "$work/source/LICENSE" "$root/vendor/hermes/LICENSE"
"$root/vendor/hermes/bin/hermes" --version

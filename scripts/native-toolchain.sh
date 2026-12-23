#!/usr/bin/env bash
# Run a command against the native toolchain hylo's native ABI is aligned to:
# Zig 0.15.x and LLVM 22 (the Rust/Inkwell side reads LLVM_SYS_221_PREFIX).
#
# Without this the shell picks whatever `zig` is first on PATH. On a machine that
# also has Zig 0.16 installed that is the wrong compiler, and the failure is
# misleading: the runtime stops at `std.Thread.Mutex` (Mutex and Condition moved
# to std.Io in 0.16), so every workload reports native-blocked with a link error
# and it reads like a compiler bug rather than a toolchain mismatch.
#
#   bash scripts/native-toolchain.sh
#   bash scripts/native-toolchain.sh cargo test --locked --manifest-path native/Cargo.toml
#
# Override either location with HYLO_ZIG_PREFIX / HYLO_LLVM_PREFIX.
set -euo pipefail

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

ZIG_PREFIX="${HYLO_ZIG_PREFIX:-}"
if [ -z "$ZIG_PREFIX" ]; then
  if [ -d /opt/homebrew/opt/zig@0.15/bin ]; then
    ZIG_PREFIX=/opt/homebrew/opt/zig@0.15
  elif command -v brew >/dev/null 2>&1 && brew --prefix zig@0.15 >/dev/null 2>&1; then
    ZIG_PREFIX="$(brew --prefix zig@0.15)"
  fi
fi
[ -n "$ZIG_PREFIX" ] && [ -x "$ZIG_PREFIX/bin/zig" ] ||
  fail "Zig 0.15 not found. Install it with 'brew install zig@0.15', or set HYLO_ZIG_PREFIX."

LLVM_PREFIX="${HYLO_LLVM_PREFIX:-}"
if [ -z "$LLVM_PREFIX" ]; then
  if [ -d /opt/homebrew/opt/llvm ]; then
    LLVM_PREFIX=/opt/homebrew/opt/llvm
  elif command -v brew >/dev/null 2>&1 && brew --prefix llvm >/dev/null 2>&1; then
    LLVM_PREFIX="$(brew --prefix llvm)"
  fi
fi
[ -n "$LLVM_PREFIX" ] && [ -x "$LLVM_PREFIX/bin/llvm-config" ] ||
  fail "LLVM 22 not found. Install it with 'brew install llvm', or set HYLO_LLVM_PREFIX."

export PATH="$ZIG_PREFIX/bin:$PATH"
export LLVM_SYS_221_PREFIX="$LLVM_PREFIX"
# Keep build scratch in this checkout even when Cargo changes the working directory.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
export TMPDIR="${HYLO_TMPDIR:-$ROOT/.reports/tmp}"
mkdir -p "$TMPDIR"

# Check the versions rather than trusting the paths, so a formula upgrade that
# moves zig@0.15 to 0.16 fails here with the reason instead of deep in a link.
ZIG_VERSION="$(zig version)"
case "$ZIG_VERSION" in
0.15.*) ;;
*) fail "native ABI is aligned to Zig 0.15.x, found $ZIG_VERSION at $ZIG_PREFIX/bin/zig." ;;
esac

LLVM_VERSION="$("$LLVM_PREFIX/bin/llvm-config" --version)"
case "$LLVM_VERSION" in
22.*) ;;
*) fail "LLVM_SYS_221_PREFIX expects LLVM 22.x, found $LLVM_VERSION at $LLVM_PREFIX." ;;
esac

if [ "$#" -eq 0 ]; then
  echo "zig $ZIG_VERSION ($ZIG_PREFIX/bin/zig)"
  echo "llvm $LLVM_VERSION ($LLVM_PREFIX)"
  echo "TMPDIR $TMPDIR"
  exit 0
fi

exec "$@"

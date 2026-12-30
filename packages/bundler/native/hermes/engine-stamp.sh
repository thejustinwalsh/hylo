# Sourced by build-engine.sh, toolchain.sh and kit.sh. The fast paths mirror
# private VM layouts. Bind each target to the source and actual build products,
# even when an output folder is reused with another source or configuration.
engine_stamp() (
  cd "$1" || exit 1
  revision=$(git -C source rev-parse --verify HEAD) || exit 1
  git -C source diff --quiet HEAD -- || exit 1
  printf '%s\n' "$revision"
  shasum -a 256 defines host/shermes host/hermesc "$2/profile" "$2/libhermesvm-config.h" "$2/libhermes.a"
)

engine_matches() (
  if [ "${3:-}" = release ]; then
    [ "$(cat "$1/$2/profile")" = release ] || exit 1
  fi
  expected=$(cat "$1/$2/engine.stamp") || exit 1
  actual=$(engine_stamp "$1" "$2") || exit 1
  [ "$expected" = "$actual" ]
)

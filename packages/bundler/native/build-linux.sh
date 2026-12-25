#!/usr/bin/env bash
# Build the Linux libraries in the Steam Runtime container, for the CPU of this machine.
# Usage: build-linux.sh [output folder inside the repository]
# Needs Docker. The files it writes belong to the calling user.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repository="$(cd "$here/../../.." && pwd)"
HYLO_STEAM_RUNTIME=3
source "$here/linux-image.sh"

# The cargo registry stays in the work folder, so that a cache can keep it.
mkdir -p "$repository/.reports/native/cargo-registry"
docker run --rm --user "$(id -u):$(id -g)" \
  --env HOME=/tmp --env HYLO_NATIVE_JOBS="${HYLO_NATIVE_JOBS:-$(nproc)}" \
  --env HYLO_ONE_WGPU="${HYLO_ONE_WGPU:-}" \
  --volume "$repository":/workspace --workdir /workspace \
  --volume "$repository/.reports/native/cargo-registry":/opt/cargo/registry \
  "$image" bash packages/bundler/native/build.sh "$@"

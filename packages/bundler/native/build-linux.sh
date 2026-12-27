#!/usr/bin/env bash
# Build generic Linux libraries in Debian 11 or the Steam x64 kit in Steam Runtime 4.
# Usage: build-linux.sh [output folder inside the repository]
# HYLO_NATIVE_KEY selects linux-x64, linux-arm64, or steam-x64. Generic Linux defaults to the host CPU.
# Needs Docker. The files it writes belong to the calling user.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repository="$(cd "$here/../../.." && pwd)"
case "${HYLO_NATIVE_KEY:-}" in
  linux-x64) HYLO_LINUX_ARCH=x64 ;;
  linux-arm64) HYLO_LINUX_ARCH=arm64 ;;
  steam-x64) HYLO_LINUX_ARCH=x64 ;;
  "") HYLO_LINUX_ARCH= ;;
  *) echo "Unknown Linux native kit: $HYLO_NATIVE_KEY" >&2; exit 1 ;;
esac
HYLO_STEAM_RUNTIME=
if [[ ${HYLO_NATIVE_KEY:-} == steam-x64 ]]; then HYLO_STEAM_RUNTIME=4; fi
source "$here/linux-image.sh"

# The cargo registry stays in the work folder, so that a cache can keep it.
mkdir -p "$repository/.reports/native/cargo-registry"
docker run --rm --platform "$platform" --user "$(id -u):$(id -g)" \
  --env HOME=/tmp --env HYLO_NATIVE_JOBS="${HYLO_NATIVE_JOBS:-}" \
  --env HYLO_NATIVE_KEY="${HYLO_NATIVE_KEY:-}" \
  --env HYLO_ONE_WGPU="${HYLO_ONE_WGPU:-}" \
  --volume "$repository":/workspace --workdir /workspace \
  --volume "$repository/.reports/native/cargo-registry":/opt/cargo/registry \
  "$image" bash -ec 'export HYLO_NATIVE_JOBS=${HYLO_NATIVE_JOBS:-$(nproc)}; exec bash packages/bundler/native/build.sh "$@"' build.sh "$@"

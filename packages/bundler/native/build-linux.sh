#!/usr/bin/env bash
# Build the Linux libraries in the Steam Runtime container, for the CPU of this machine.
# Usage: build-linux.sh [output folder inside the repository]
# Needs Docker. The files it writes belong to the calling user.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repository="$(cd "$here/../../.." && pwd)"
source "$here/versions.sh"

case "$(uname -m)" in
  x86_64 | amd64)
    arguments=()
    ;;
  arm64 | aarch64)
    arguments=(
      --build-arg BASE=registry.gitlab.steamos.cloud/steamrt/sniper/sdk/arm64@sha256:966ad3ef70751b98253f031d22c5b75798ceb9c49612b0a3489fc5f8f58858fc
      --build-arg RUSTUP_TARGET=aarch64-unknown-linux-gnu
      --build-arg RUSTUP_SHA256=e3853c5a252fca15252d07cb23a1bdd9377a8c6f3efa01531109281ae47f841c
    )
    ;;
  *) echo "No Linux build for $(uname -m)." >&2; exit 1 ;;
esac
if [[ -n "${HYLO_ONE_WGPU:-}" ]]; then
  arguments+=(--build-arg MORE_PACKAGES=libclang-dev)
fi
docker build --tag hylo-linux-builder --build-arg RUST_VERSION="$RUST_VERSION" \
  ${arguments[@]+"${arguments[@]}"} --file "$here/linux-builder.Dockerfile" "$here"
# The cargo registry stays in the work folder, so that a cache can keep it.
mkdir -p "$repository/.reports/native/cargo-registry"
docker run --rm --user "$(id -u):$(id -g)" \
  --env HOME=/tmp --env HYLO_NATIVE_JOBS="${HYLO_NATIVE_JOBS:-$(nproc)}" \
  --env HYLO_ONE_WGPU="${HYLO_ONE_WGPU:-}" \
  --volume "$repository":/workspace --workdir /workspace \
  --volume "$repository/.reports/native/cargo-registry":/opt/cargo/registry \
  hylo-linux-builder bash packages/bundler/native/build.sh "$@"

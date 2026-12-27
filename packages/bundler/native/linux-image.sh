# Sourced by build-linux.sh and test-linux.sh. Sets $image and $platform.
# The default is Debian 11. HYLO_STEAM_RUNTIME selects Valve's SDK for a Steam build or test.
source "$here/versions.sh"
case "${HYLO_LINUX_ARCH:-$(uname -m)}" in
  x64 | x86_64 | amd64) platform=linux/amd64 ;;
  arm64 | aarch64) platform=linux/arm64 ;;
  *) echo "No Linux builder for ${HYLO_LINUX_ARCH:-$(uname -m)}." >&2; exit 1 ;;
esac
registry=registry.gitlab.steamos.cloud/steamrt
case "${HYLO_STEAM_RUNTIME:-}-$platform" in
  -linux/*) base="docker.io/library/debian:bullseye-slim@sha256:e5b6442dd2e9684cf5e87d8338b5968f3b348636fc0be6d7850a381e3731a2bd" ;;
  3-linux/amd64) base="$registry/sniper/sdk@sha256:ee829e4437aa6470b1c094ce52b99f4723ac4b32ccd0c8e13e8750a9949d728c" ;;
  3-linux/arm64) base="$registry/sniper/sdk/arm64@sha256:966ad3ef70751b98253f031d22c5b75798ceb9c49612b0a3489fc5f8f58858fc" ;;
  4-linux/amd64) base="$registry/steamrt4/sdk@sha256:e40be07386a331aac273d901786891f53e335b0b999e3168b8b79d9032ec76a8" ;;
  4-linux/arm64) base="$registry/steamrt4/sdk/arm64@sha256:c83780a1c758af490f09fdebbe91623f4c221574d989339a95eec62775ceaa1b" ;;
  *) echo "No Steam Runtime $HYLO_STEAM_RUNTIME image for $platform." >&2; exit 1 ;;
esac
arguments=(--build-arg BASE="$base")
if [[ -z "${HYLO_STEAM_RUNTIME:-}" ]]; then
  arguments+=(--build-arg BULLSEYE_BACKPORTS=1)
fi
if [[ $platform == linux/arm64 ]]; then
  arguments+=(
    --build-arg RUSTUP_TARGET=aarch64-unknown-linux-gnu
    --build-arg RUSTUP_SHA256=e3853c5a252fca15252d07cb23a1bdd9377a8c6f3efa01531109281ae47f841c
  )
fi
if [[ -n "${HYLO_ONE_WGPU:-}" ]]; then
  arguments+=(--build-arg MORE_PACKAGES=libclang-dev)
fi
image=hylo-linux-builder
if [[ -n "${HYLO_STEAM_RUNTIME:-}" ]]; then image="hylo-linux-runtime-$HYLO_STEAM_RUNTIME"; fi
docker build --platform "$platform" --tag "$image" --build-arg RUST_VERSION="$RUST_VERSION" \
  "${arguments[@]}" --file "$here/linux-builder.Dockerfile" "$here"

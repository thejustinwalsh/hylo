# Sourced by build-linux.sh and test-linux.sh: builds a Steam Runtime SDK image
# for the CPU of this machine. HYLO_STEAM_RUNTIME picks the runtime, 3 or 4.
# The libraries are built in 3, whose glibc 2.31 is the oldest, and load in 4.
# Sets $image to the tag. Needs Docker.
source "$here/versions.sh"
registry=registry.gitlab.steamos.cloud/steamrt
case "${HYLO_STEAM_RUNTIME:-3}-$(uname -m)" in
  3-x86_64 | 3-amd64) base="$registry/sniper/sdk@sha256:ee829e4437aa6470b1c094ce52b99f4723ac4b32ccd0c8e13e8750a9949d728c" ;;
  3-arm64 | 3-aarch64) base="$registry/sniper/sdk/arm64@sha256:966ad3ef70751b98253f031d22c5b75798ceb9c49612b0a3489fc5f8f58858fc" ;;
  4-x86_64 | 4-amd64) base="$registry/steamrt4/sdk@sha256:e40be07386a331aac273d901786891f53e335b0b999e3168b8b79d9032ec76a8" ;;
  4-arm64 | 4-aarch64) base="$registry/steamrt4/sdk/arm64@sha256:c83780a1c758af490f09fdebbe91623f4c221574d989339a95eec62775ceaa1b" ;;
  *) echo "No Steam Runtime ${HYLO_STEAM_RUNTIME:-3} image for $(uname -m)." >&2; exit 1 ;;
esac
arguments=(--build-arg BASE="$base")
case "$(uname -m)" in
  arm64 | aarch64)
    arguments+=(
      --build-arg RUSTUP_TARGET=aarch64-unknown-linux-gnu
      --build-arg RUSTUP_SHA256=e3853c5a252fca15252d07cb23a1bdd9377a8c6f3efa01531109281ae47f841c
    )
    ;;
esac
if [[ -n "${HYLO_ONE_WGPU:-}" ]]; then
  arguments+=(--build-arg MORE_PACKAGES=libclang-dev)
fi
image=hylo-linux-builder
if [[ "${HYLO_STEAM_RUNTIME:-3}" != 3 ]]; then image="hylo-linux-runtime-$HYLO_STEAM_RUNTIME"; fi
docker build --tag "$image" --build-arg RUST_VERSION="$RUST_VERSION" \
  "${arguments[@]}" --file "$here/linux-builder.Dockerfile" "$here"

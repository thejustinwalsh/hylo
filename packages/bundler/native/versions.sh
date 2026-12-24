# Pinned inputs of the native build. Sourced by build.sh and read by the workflows.
SDL_VERSION=3.4.4
SDL_URL="https://github.com/libsdl-org/SDL/releases/download/release-$SDL_VERSION/SDL3-$SDL_VERSION.tar.gz"
SDL_SHA256=ee712dbe6a89bb140bbfc2ce72358fb5ee5cc2240abeabd54855012db30b3864

# The headers and libwgpu_native come from the same npm package that the app loads.
WGPU_VERSION=29.1.0
WGPU_SHA256_darwin_arm64=146c6779fce94036e5fa939f88a89edc6ba03e20413ac721e06a02bb766d5f2c
WGPU_SHA256_linux_x64=c0624ff5d8b71ac4f58396945bba971915859fdcc60adb84444e396dc0afaa10
WGPU_SHA256_linux_arm64=dd09c35cea2fb1f26b41503819bfada780c12151e33a637dfda183880eaa825c
WGPU_SHA256_win32_x64=75388952a8960cb0a28b2f68b3a6a1ebb4bfb11045658b794978d0a8aeede6c2

RUST_VERSION=1.97.1
# The oldest macOS that the libraries load on. Bun needs 13.
MACOS_MINIMUM=13.0

# Only for the branch feat/one-wgpu: its workflow runs build and test the one library.
# Do not merge this. See ../../host/one-wgpu.
if [[ "${GITHUB_REF_NAME:-}" == feat/one-wgpu ]]; then
  export HYLO_ONE_WGPU=1
fi

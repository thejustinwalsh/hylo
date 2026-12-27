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

# Linux only: the sources of the wgpu-bun shim and of the audio binding. Their
# published binaries need glibc 2.34 and 2.35, so build.sh builds them again in
# the target's Linux container. The commits are the tags v29.1.0 and v2.3.0.
WGPU_SOURCE_COMMIT=58925ede019e4451404e137e6272abc934e59f4f
WGPU_SOURCE_SHA256=c25a250b48f6bbd0b07a6c9b1380e530bea9e9cd5a58230ee56654b93110f716
AUDIO_SOURCE_COMMIT=07003b2e44796de5242c534dd3a8ce63f23f02f3
AUDIO_SOURCE_SHA256=19a067e9982505650411de7c0476d26e065f875ccb4893bddb84ae0a0c8fdaf8

RUST_VERSION=1.97.1
# The oldest macOS that the libraries load on. Bun needs 13.
MACOS_MINIMUM=13.0

# One library with wgpu-native and Blitz, see ../../host/one-wgpu. 0 builds Blitz
# alone, beside the released wgpu-native.
: "${HYLO_ONE_WGPU=1}"
if [[ "$HYLO_ONE_WGPU" == 0 ]]; then HYLO_ONE_WGPU=""; fi

#!/usr/bin/env bash
# Build the native libraries of this system's platform package:
# SDL3, the window library, and wgpu-native with the Blitz DOM library inside it.
# On Linux also the wgpu-bun shim and the audio binding.
# Usage: build.sh [output folder]   (default: ../platforms/<system>-<cpu>/lib)
# HYLO_ONE_WGPU=0 builds the Blitz DOM library alone, for the released wgpu-native. See
# ../../host/one-wgpu.
# Needs cmake, a C compiler, cargo, libclang and curl. On Linux, run it through build-linux.sh.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repository="$(cd "$here/../../.." && pwd)"
source "$here/versions.sh"

case "$(uname -s)" in
  Darwin) system=darwin ;;
  Linux) system=linux ;;
  MINGW* | MSYS* | CYGWIN*) system=win32 ;;
  *) echo "No native build for $(uname -s)." >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) cpu=arm64 ;;
  x86_64 | amd64) cpu=x64 ;;
  *) echo "No native build for $(uname -m)." >&2; exit 1 ;;
esac
system_key="$system-$cpu"
key="${HYLO_NATIVE_KEY:-$system_key}"
if [[ $key != "$system_key" && ! ( $key == steam-x64 && $system_key == linux-x64 ) ]]; then
  echo "Cannot build native kit $key on $system_key." >&2
  exit 1
fi
checksum="WGPU_SHA256_${system}_${cpu}"
if [[ -z "${!checksum:-}" ]]; then
  echo "wgpu-bun has no package for $key, so there is no native build for it." >&2
  exit 1
fi
out="${1:-$here/../platforms/$key/lib}"
work="${HYLO_NATIVE_WORK:-$repository/.reports/native/$key}"
jobs="${HYLO_NATIVE_JOBS:-4}"
mkdir -p "$out" "$work"
out="$(cd "$out" && pwd)"
tar_options=()
cmake_options=()
rust_flags=()
if [[ $system == win32 ]]; then
  # cmake and cargo are Windows programs and need Windows paths.
  here="$(cygpath -m "$here")"
  repository="$(cygpath -m "$repository")"
  work="$(cygpath -m "$work")"
  out="$(cygpath -m "$out")"
  tar_options=(--force-local)
  # Link the C runtime into each library, so that the app needs no redistributable.
  cmake_options=(-DCMAKE_POLICY_DEFAULT_CMP0091=NEW -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded)
  rust_flags=(-C target-feature=+crt-static)
fi

# The libraries name source files in their errors. Name them without this machine's folders,
# which can have the name of a person. The flags are encoded, as a path can have a space.
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
if [[ $system == win32 ]]; then
  # rustc compares with the paths that cargo gives it, which have backslashes.
  cargo_home="$(cygpath -w "$cargo_home")"
  folder="$(cygpath -w "$repository")"
  rust_flags+=("--remap-path-prefix=$folder=hylo")
  # Microsoft's compiler can only leave out the start of a path. This flag ends at a space too.
  if [[ "$folder" != *" "* ]]; then
    export CFLAGS="${CFLAGS:-} -d1trimfile:$folder" CXXFLAGS="${CXXFLAGS:-} -d1trimfile:$folder"
  fi
else
  # Later ones win, so the more special folder comes last.
  rust_flags+=("--remap-path-prefix=$repository=hylo")
  for folder in "$repository=hylo" "$cargo_home=cargo"; do
    # These flags end at a space.
    if [[ "$folder" == *" "* ]]; then continue; fi
    export CFLAGS="${CFLAGS:-} -ffile-prefix-map=$folder" CXXFLAGS="${CXXFLAGS:-} -ffile-prefix-map=$folder"
  done
fi
rust_flags+=("--remap-path-prefix=$cargo_home=cargo")
# With rust-src installed, inlined standard library code can name the local sysroot.
rust_sysroot="$(rustc --print sysroot)"
if [[ $system == win32 ]]; then
  rust_sysroot_real="$(cd "$(cygpath -u "$rust_sysroot")" && cygpath -w "$(pwd -P)")"
else
  rust_sysroot_real="$(cd "$rust_sysroot" && pwd -P)"
fi
rust_flags+=("--remap-path-prefix=$rust_sysroot=rust" "--remap-path-prefix=$rust_sysroot_real=rust")
CARGO_ENCODED_RUSTFLAGS="$(printf '%s\x1f' "${rust_flags[@]}")"
export CARGO_ENCODED_RUSTFLAGS="${CARGO_ENCODED_RUSTFLAGS%$'\x1f'}"

sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1
}
# fetch <url> <sha256> <file>: download once, and refuse a file with another hash.
fetch() {
  if [[ ! -f "$3" || "$(sha256 "$3")" != "$2" ]]; then
    curl --fail --silent --show-error --location --retry 3 --output "$3.part" "$1"
    mv "$3.part" "$3"
  fi
  if [[ "$(sha256 "$3")" != "$2" ]]; then
    echo "$3 does not have the pinned SHA-256 $2." >&2
    exit 1
  fi
}

fetch "$SDL_URL" "$SDL_SHA256" "$work/sdl.tar.gz"
fetch "https://registry.npmjs.org/@wgpu-bun/$system_key/-/$system_key-$WGPU_VERSION.tgz" "${!checksum}" "$work/wgpu.tgz"
# Linux builds the audio binding from it. Everywhere, licenses.mjs reads which crates are in it.
fetch "https://github.com/ircam-ismm/node-web-audio-api/archive/$AUDIO_SOURCE_COMMIT.tar.gz" \
  "$AUDIO_SOURCE_SHA256" "$work/audio-source.tar.gz"
rm -rf "$work/sdl-source" "$work/wgpu" "$work/audio-source"
mkdir -p "$work/sdl-source" "$work/wgpu" "$work/audio-source"
tar ${tar_options[@]+"${tar_options[@]}"} -xzf "$work/sdl.tar.gz" -C "$work/sdl-source" --strip-components 1
tar ${tar_options[@]+"${tar_options[@]}"} -xzf "$work/wgpu.tgz" -C "$work/wgpu" --strip-components 1
tar ${tar_options[@]+"${tar_options[@]}"} -xzf "$work/audio-source.tar.gz" -C "$work/audio-source" --strip-components 1

if [[ $system == darwin ]]; then
  export MACOSX_DEPLOYMENT_TARGET="$MACOS_MINIMUM"
fi
sdl_options=()
if [[ $system == linux ]]; then
  # SDL loads X11, Wayland and the audio systems when it uses them, so the
  # library needs none of them to start.
  sdl_options=(-DSDL_UNIX_CONSOLE_BUILD=OFF -DSDL_X11=ON -DSDL_WAYLAND=ON -DSDL_WAYLAND_LIBDECOR=OFF
    -DSDL_X11_XSCRNSAVER=OFF -DSDL_X11_XTEST=OFF)
fi
cmake -S "$work/sdl-source" -B "$work/sdl-build" -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_INSTALL_PREFIX="$work/sdl" -DBUILD_SHARED_LIBS=ON -DSDL_STATIC=OFF \
  -DSDL_TEST_LIBRARY=OFF -DSDL_TESTS=OFF -DSDL_EXAMPLES=OFF \
  ${sdl_options[@]+"${sdl_options[@]}"} ${cmake_options[@]+"${cmake_options[@]}"}
cmake --build "$work/sdl-build" --config Release --parallel "$jobs"
cmake --install "$work/sdl-build" --config Release

cmake -S "$here" -B "$work/window-build" -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_PREFIX_PATH="$work/sdl" -DHYLO_WGPU="$work/wgpu" \
  -DHYLO_WINDOW_SOURCE="$repository/packages/host/webgpu" ${cmake_options[@]+"${cmake_options[@]}"}
cmake --build "$work/window-build" --config Release --parallel "$jobs"

linker=()
if [[ -n "${HYLO_ONE_WGPU:-}" ]]; then
  source="$repository/packages/host/one-wgpu"
  bash "$source/fetch.sh"
  built="$work/one-target/release/libhylo_one_wgpu"
  dom=libwgpu_native
  if [[ $system == linux ]]; then
    # The window library asks for it by this name.
    linker=(-- -C link-arg=-Wl,-soname,libwgpu_native.so)
  elif [[ $system == win32 && -z "${LIBCLANG_PATH:-}" ]]; then
    export LIBCLANG_PATH="C:/Program Files/LLVM/bin"
  fi
else
  source="$repository/packages/host/blitz-dom"
  bash "$source/patch-crates.sh"
  built="$work/blitz-target/release/libhylo_blitz_dom"
  dom=libhylo_blitz_dom
fi
CARGO_TARGET_DIR="$(dirname "$(dirname "$built")")" cargo rustc --release --locked --jobs "$jobs" \
  --manifest-path "$source/Cargo.toml" ${linker[@]+"${linker[@]}"}
# The packages and the host tell the two builds apart by these files.
rm -f "$out"/libhylo_blitz_dom.* "$out"/libwgpu_native.* "$out"/wgpu_native.*

case $system in
  darwin)
    cp -f "$work/sdl/lib/libSDL3.0.dylib" "$work/window-build/libhylo_webgpu_window.dylib" "$out/"
    cp -f "$built.dylib" "$out/$dom.dylib"
    install_name_tool -id "@rpath/$dom.dylib" "$out/$dom.dylib"
    strip -x "$out"/*.dylib
    for library in "$out"/*.dylib; do codesign --force --sign - "$library"; done
    ;;
  linux)
    # cp follows the links to the one real file, which is loaded by its SONAME.
    cp -fL "$work/sdl/lib/libSDL3.so.0" "$work/window-build/libhylo_webgpu_window.so" "$out/"
    cp -f "$built.so" "$out/$dom.so"
    # Build both from source against the same runtime as the rest of the kit.
    fetch "https://github.com/argon-chat/wgpu/archive/$WGPU_SOURCE_COMMIT.tar.gz" \
      "$WGPU_SOURCE_SHA256" "$work/wgpu-source.tar.gz"
    rm -rf "$work/wgpu-source"
    mkdir -p "$work/wgpu-source"
    tar -xzf "$work/wgpu-source.tar.gz" -C "$work/wgpu-source" --strip-components 1
    CARGO_TARGET_DIR="$work/shim-target" cargo build --release --locked --jobs "$jobs" \
      --manifest-path "$work/wgpu-source/shim/Cargo.toml"
    # The project has no lock file. Ours pins every crate.
    cp -f "$here/audio/Cargo.lock" "$work/audio-source/Cargo.lock"
    CARGO_TARGET_DIR="$work/audio-target" cargo build --release --locked --jobs "$jobs" \
      --manifest-path "$work/audio-source/Cargo.toml"
    cp -f "$work/shim-target/release/libwgpu_bun_shim.so" "$out/"
    if [[ $cpu == x64 ]]; then audio=node-web-audio-api.linux-x64-gnu.node; else audio=node-web-audio-api.linux-arm64-gnu.node; fi
    cp -f "$work/audio-target/release/libnode_web_audio_api.so" "$out/$audio"
    strip --strip-unneeded "$out"/*.so* "$out"/*.node
    ;;
  win32)
    cp -f "$work/sdl/bin/SDL3.dll" "$work/window-build/Release/libhylo_webgpu_window.dll" "$out/"
    if [[ $dom == libwgpu_native ]]; then
      cp -f "$work/one-target/release/hylo_one_wgpu.dll" "$out/wgpu_native.dll"
    else
      cp -f "$work/blitz-target/release/hylo_blitz_dom.dll" "$out/libhylo_blitz_dom.dll"
    fi
    ;;
esac
cp -f "$work/sdl-source/LICENSE.txt" "$out/../LICENSE-SDL3.txt"
ls -l "$out"

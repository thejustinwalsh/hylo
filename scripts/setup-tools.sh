#!/usr/bin/env bash
# Explicit opt-ins only. See optional-tools.md for prerequisites and runner paths.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"

usage() {
  cat <<'HELP'
Usage: bash scripts/setup-tools.sh TOOL [TOOL ...]
  hermes        build Hermes and hermesc for runtime parity
  ant           fetch Ant for Apple silicon
  lumen perry   build either comparison tool with Cargo
  spirv-cross   build the shader translator
  spirv-val     build the SPIR-V validator
  dxc           fetch the Windows x64 DirectX Shader Compiler
Downloads only named tools. Outputs stay in vendor/. See scripts/optional-tools.md.
HELP
}

case "${1:-}" in ''|-h|--help) usage; exit 0 ;; esac
for tool in "$@"; do
  case "$tool" in
    hermes|ant|lumen|perry|spirv-cross|spirv-val|dxc) ;;
    *) echo "Unknown tool: $tool" >&2; usage >&2; exit 2 ;;
  esac
done

check_sha() {
  local actual
  if command -v sha256sum >/dev/null; then
    actual=$(sha256sum "$1")
  else
    actual=$(shasum -a 256 "$1")
  fi
  if [[ ${actual%% *} != "$2" ]]; then
    echo "SHA-256 mismatch for $1" >&2
    exit 1
  fi
}

download() {
  curl -qfsSL --proto '=https' --proto-redir '=https' --max-time 240 --retry 2 -o "$work/archive" "$1"
  check_sha "$work/archive" "$2"
}

khronos() {
  download "https://github.com/KhronosGroup/$1/archive/refs/tags/vulkan-sdk-$2.tar.gz" "$3"
  mkdir -p "$4"
  tar -xzf "$work/archive" -C "$4" --strip-components=1
}

cargo_tool() {
  git init -q "$src"
  GIT_TERMINAL_PROMPT=0 git -C "$src" -c credential.helper= fetch --depth=1 "https://github.com/$1.git" "$2"
  git -C "$src" checkout -q --detach "$2"
  test "$(git -C "$src" rev-parse HEAD)" = "$2"
  shift 2
  (cd "$src" && cargo build --locked --release -j "${JOBS:-4}" --target-dir "$work/target" -p "$tool" "$@")
  install -m 755 "$work/target/release/$tool" "$dest/bin/$tool"
}

cmake_tool() {
  local binary=$1
  shift
  cmake -S "$src" -B "$work/build" -G Ninja -DCMAKE_BUILD_TYPE=Release "$@"
  cmake --build "$work/build" --parallel "${JOBS:-4}" --target "$tool"
  install -m 755 "$work/build/$binary" "$dest/bin/$tool"
}

setup() (
  tool=$1
  if [[ "$tool" == hermes ]]; then
    exec bash "$root/scripts/build-hermes.sh"
  fi
  work="$(mktemp -d "${TMPDIR:-/tmp}/hylo-tool.XXXXXXXX")"
  trap 'rm -rf "$work"' EXIT
  src="$work/source"
  dest="$root/vendor/$tool"
  echo "Preparing $tool in $dest"
  case "$tool" in
    dxc)
      download https://github.com/microsoft/DirectXShaderCompiler/releases/download/v1.9.2602.24/dxc_2026_05_27.zip \
        cf658aacf070d3045e31b8f1f8a696c2945f37c1095019481ef7c513368db3b4
      mkdir -p "$dest/windows-x64"
      unzip -joC "$work/archive" 'LICENSE-*.txt' -d "$dest"
      unzip -jo "$work/archive" 'bin/x64/dxc.exe' 'bin/x64/dxcompiler.dll' 'bin/x64/dxil.dll' -d "$dest/windows-x64"
      exit 0 ;;
    ant)
      download https://github.com/themackabu/ant/releases/download/v12.1.094641eb.1/ant-darwin-aarch64.zip \
        897b7dde798aa90fed6985e2fd1bfd4310fb5f031d92cfb09aa563a87ce30fc0
      entry=$(unzip -Z1 "$work/archive" | grep -E '(^|/)ant(-darwin-aarch64)?$')
      unzip -p "$work/archive" "$entry" > "$work/ant"
      check_sha "$work/ant" 870c01cee8933ad2512cfe720ba5316eaf6650a6f0b818991f42a5707a255f62
      download https://raw.githubusercontent.com/themackabu/ant/094641eb4f25fdf92beb16936aa0ebd12d9dffff/LICENSE.txt \
        1a2c7c0f760362212e721b892669840382f2eb9ce39632d63270658c2d24aaa8
      mkdir -p "$dest/bin"
      install -m 644 "$work/archive" "$dest/LICENSE"
      install -m 755 "$work/ant" "$dest/bin/ant"
      exit 0 ;;
  esac
  mkdir -p "$dest/bin"
  case "$tool" in
    lumen) cargo_tool lucid-softworks/lumen 8ee97e561d29089fdbbb27c693e82bdbd4684c45 --bin lumen ;;
    perry)
      cargo_tool PerryTS/perry 1d46ef63d309158576d7b16e6a0bec3da0e54bff -p perry-runtime
      mkdir -p "$dest/lib"
      install -m 644 "$work/target/release/libperry_runtime.a" "$dest/lib/" ;;
    spirv-cross)
      khronos SPIRV-Cross 1.4.363.0 f708982e88b763ef5b0394ed468fc2c3628f68cdab89f2e7a946cd628c04e721 "$src"
      cmake_tool spirv-cross -DSPIRV_CROSS_ENABLE_TESTS=OFF ;;
    spirv-val)
      khronos SPIRV-Tools 1.4.357.0 d31e7109b6ef3559067e53e520870eafed7c9534d00db9728814b6df03fa4a5e "$src"
      khronos SPIRV-Headers 1.4.357.0 4d703067a7e06331ccb37bdfed3f9b7879cc61969a2689ae95c95db34a47ff07 "$work/headers"
      cmake_tool tools/spirv-val -DSPIRV-Headers_SOURCE_DIR="$work/headers" -DSPIRV_SKIP_TESTS=ON -DSPIRV_WERROR=OFF
      install -m 644 "$work/headers/LICENSE" "$dest/LICENSE.headers" ;;
  esac
  install -m 644 "$src/LICENSE" "$dest/LICENSE"
)

for tool in "$@"; do setup "$tool"; done

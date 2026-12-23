#!/usr/bin/env bash
# Explicit opt-ins only. See optional-tools.md for prerequisites and runner paths.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"

usage() {
  cat <<'HELP'
Usage: bash scripts/setup-tools.sh TOOL [TOOL ...]
  spirv-cross   build the shader translator
  spirv-val     build the SPIR-V validator
  dxc           fetch the Windows x64 DirectX Shader Compiler
Downloads only named tools. Outputs stay in vendor/. See scripts/optional-tools.md.
HELP
}

case "${1:-}" in ''|-h|--help) usage; exit 0 ;; esac
for tool in "$@"; do
  case "$tool" in
    spirv-cross|spirv-val|dxc) ;;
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

cmake_tool() {
  local binary=$1
  shift
  cmake -S "$src" -B "$work/build" -G Ninja -DCMAKE_BUILD_TYPE=Release "$@"
  cmake --build "$work/build" --parallel "${JOBS:-4}" --target "$tool"
  install -m 755 "$work/build/$binary" "$dest/bin/$tool"
}

setup() (
  tool=$1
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
  esac
  mkdir -p "$dest/bin"
  case "$tool" in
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

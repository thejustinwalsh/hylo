#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../native/shader"
llvm="$LLVM_SYS_221_PREFIX/bin/llvm-config"
lib="$("$llvm" --libdir)"
mkdir -p build
# llvm-config emits shell words for the selected LLVM installation.
read -r -a flags <<< "$("$llvm" --cxxflags)"
read -r -a libs <<< "$("$llvm" --system-libs)"
"${CXX:-c++}" "${flags[@]}" -std=c++17 -Iinclude -dynamiclib src/hylo_mlir.cpp \
  -L"$lib" -lMLIRCAPIIR -lMLIRCAPIRegisterEverything -lMLIR -lLLVM ${libs[@]+"${libs[@]}"} \
  -Wl,-rpath,"$lib" -Wl,-install_name,@rpath/libhylo_mlir.dylib -o build/libhylo_mlir.dylib

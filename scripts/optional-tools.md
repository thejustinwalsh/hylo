# Optional tools

The [shader compiler](../native/shader/README.md) emits SPIR-V on its own. Select the extra tools to build in this checkout.

```sh
bash scripts/setup-tools.sh spirv-cross spirv-val
export PATH="$PWD/vendor/spirv-cross/bin:$PWD/vendor/spirv-val/bin:$PATH"
bun run test:shader
```

The script verifies SHA-256 before extracting archives and keeps local tools in the ignored `vendor/` tree. Use Bash, curl, tar, CMake, Ninja, Python 3, a C++ compiler and either shasum or sha256sum. Set `JOBS` to change build parallelism from four.

| Tool          | Function and upstream notices                                                                                                                                                                                                                             |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spirv-cross` | [SPIRV-Cross 1.4.363.0](https://github.com/KhronosGroup/SPIRV-Cross/blob/vulkan-sdk-1.4.363.0/LICENSE) translates SPIR-V to GLSL, ESSL, HLSL and MSL.                                                                                                     |
| `spirv-val`   | [SPIRV-Tools](https://github.com/KhronosGroup/SPIRV-Tools/blob/vulkan-sdk-1.4.357.0/LICENSE) and [SPIRV-Headers](https://github.com/KhronosGroup/SPIRV-Headers/blob/vulkan-sdk-1.4.357.0/LICENSE) 1.4.357.0 validate emitted modules during fan-out.      |
| `dxc`         | [Microsoft DXC v1.9.2602.24](https://github.com/microsoft/DirectXShaderCompiler/releases/tag/v1.9.2602.24) stages Windows x64 binaries and license files via unzip. This path requires a separate Windows check. Set `HYLO_DXC` for an existing compiler. |

Regenerating the operator table with `coverage/harvest.ts` also needs external `glslangValidator` and `mlir-translate`.

## Other inputs

The shader tests and examples use [three.js 0.184.0](https://github.com/mrdoob/three.js/blob/r184/LICENSE) and [fast-check 4.11.1](https://github.com/dubzzz/fast-check/blob/v4.11.1/packages/fast-check/LICENSE), both MIT. The matrix was derived from the three.js TSL export names. The shader bridge links the host's [LLVM and MLIR libraries](https://github.com/llvm/llvm-project/blob/llvmorg-22.1.8/llvm/LICENSE.TXT). Keep upstream notices with their tools and review each license before redistributing build outputs.

## CI cache

The manual [shader tool workflow](../.github/workflows/shader-tools.yml) builds and smoke-tests the two Khronos tools separately on macOS. Cache keys include the OS, architecture, build tools and hashes of the workflow and setup script. Restore executable caches only from trusted builds with an exact key. Keep caches out of release artifacts.

## Additional comparison tools

Run `bash scripts/setup-tools.sh` with one or more tool names. These opt-in builds require the upstream build prerequisites. The setup script runs no comparisons.

| Tool     | Source and scope                                                                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `hermes` | [Hermes](https://github.com/facebook/hermes/tree/2c0e8ff2003a70fb336895f5c3965539ec01a2b2) and hermesc serve runtime parity tests. The test setup also calls [build-hermes.sh](build-hermes.sh). |
| `ant`    | [Ant v12.1.094641eb.1](https://github.com/themackabu/ant/releases/tag/v12.1.094641eb.1) is a comparison runtime for Apple silicon.                                                               |
| `lumen`  | [Lumen](https://github.com/lucid-softworks/lumen/tree/8ee97e561d29089fdbbb27c693e82bdbd4684c45) is a comparison runtime built with Cargo.                                                        |
| `perry`  | [Perry](https://github.com/PerryTS/perry/tree/1d46ef63d309158576d7b16e6a0bec3da0e54bff) builds the comparison compiler and its static runtime in `vendor/perry/lib`.                             |

Set `HYLO_HERMES` to the path of the built executable to include it in `bun run test:three`. The Node benchmark checksum check runs independently. The comparison tools are external and retain their own terms.

## Native SDL3 WebGPU host

The [Metal host experiments](../examples/ubrowser/webgpu/README.md) have an isolated setup script for their pinned Bun executable and WebGPU binding. Install SDL3 and pkg-config separately. The direct Rust bridge builds wgpu from its pinned Cargo lockfile when the Metal feature is selected. GPU binaries are local build or installation outputs. The optional `bun run verify:webgpu:executable` gate packages SDL3 and wgpu dynamic libraries beside Bun 1.5.0 AOT and JIT executables and verifies both on Metal. See [third-party notices](../THIRD_PARTY.md).

# Native WebGPU bridge

The native GPU crate is a standalone Rust workspace, independent of the LLVM compiler. Its dependency-free default feature contains generational resource handles and completion tickets. An optional macOS Metal feature links pinned wgpu 30.0.2, owns a surface-compatible adapter, device and queue, and exposes a small surface bring-up ABI.

The direct Metal experiment is driven by the [Bun SDL3 harness](../../examples/ubrowser/webgpu/rust-clear.ts). On Apple M4, it presents 60 frames, verifies RGBA [51, 153, 204, 255] from the acquired surface, resizes, suspends and resumes, then reopens a context and rejects its stale handle. The [prototype comparison](../../examples/ubrowser/webgpu/README.md) also runs unchanged Three.js and React Three Fiber on a separate wgpu-bun path.

## Checks and ABI

From the repository root:

```sh
bun run test:gpu-foundation
bun run verify:webgpu:metal
```

The first command tests the resource arena and completion tickets and checks generated bindings. The second exercises actual GPU rendering in the isolated optional example and requires a macOS Metal display session, SDL3, the Rust toolchain and Xcode Command Line Tools.

[metal.json](abi/metal.json) defines the initial ABI. The [generator](codegen/generate.mjs) emits the [Bun symbol table](generated/metal-ffi.ts), [C header](include/hylo_gpu_metal.h) and Rust constants with compile-time signature checks. Run `node native/gpu/codegen/generate.mjs` when updating the ABI. The [crate contract](AGENTS.md) documents lifetime, status and thread restrictions.

The next checked unit is GPU buffers. The [WebIDL generator](webidl/generate.mjs) reads the pinned Webref WebGPU IDL and generates the buffer descriptor interface, safe integer conversion and standard usage flags. Its Rust mask is included in native buffer validation. The [Bun buffer proof](../../examples/ubrowser/webgpu/buffer-proof.ts) creates two real buffers, writes 32 bytes, copies bytes 8–23, polls a native Read map ticket and checks the exact result. A second context verifies ownership. Invalid flags, unaligned writes, a short output, duplicate mapping, destruction with a pending map and stale handles are rejected. Cancellation retains the request until callback settlement, then the GPU proof verifies zero live buffers and zero pending tickets.

Regenerate WebIDL artifacts with `npm --prefix native/gpu/webidl ci --ignore-scripts`, then `node native/gpu/webidl/generate.mjs`. The encoder covers a strict, safe descriptor subset. The bridge currently rejects mappedAtCreation, exposes asynchronous copy-out readback rather than the full browser mapped-range API, and uses one direct copy submission at a time. Resource creation for textures, shaders, pipelines, bind groups, command encoders, generalized queue submission and the JS WebGPU object surface are subsequent units. Compare encoder replay with direct calls after those operations have real application coverage.
